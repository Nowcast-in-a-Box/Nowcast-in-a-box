package handler_test

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Explicit opt-in. Supply one day of 6-minute CREF files, in UTC order.
// A private state root keeps real schedules and order history untouched.
func TestCMAArrivalReplay(t *testing.T) {
	src := os.Getenv("NIB_CMA_REPLAY")
	if src == "" {
		t.Skip("set NIB_CMA_REPLAY to a CREF folder")
	}
	files, err := filepath.Glob(filepath.Join(src, "*.bin"))
	if err != nil || len(files) < 8 {
		t.Fatal("need eight consecutive files")
	}
	repo, _ := filepath.Abs("../..")
	cfg, err := handler.Load(filepath.Join(repo, "config.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	root, err := os.MkdirTemp(os.Getenv("NIB_REPLAY_OUTPUT"), "cma-replay-")
	if err != nil {
		t.Fatal(err)
	}
	t.Log(root)
	cfg.Source = filepath.Join(root, "config.yaml")
	cfg.Paths.Resources = repo
	cfg.Paths.Runs = filepath.Join(root, "runs")
	cfg.Paths.Orders = filepath.Join(root, "orders")
	cfg.Paths.Artifacts = filepath.Join(root, "artifacts")
	cfg.Runtime.Token = "token"
	input := filepath.Join(root, "incoming")
	if err = os.Mkdir(input, 0700); err != nil {
		t.Fatal(err)
	}
	settings, _ := json.Marshal(map[string]any{"data_roots": map[string]string{"cma_radar": input}})
	if err = os.WriteFile(filepath.Join(root, "nib-settings.json"), settings, 0600); err != nil {
		t.Fatal(err)
	}
	cfg.DataRoots = map[string]string{"cma_radar": input}
	server := handler.NewServer(cfg)
	server.Resources.Data["cma_radar"].Container.Image = "nib-reader-cma-radar:desktop-live-v2"
	model := "pysteps_lk"
	if os.Getenv("NIB_REPLAY_MODEL") == "nowcastnet" {
		model = "nowcastnet"
	}
	order := map[string]any{"schema_version": "nib.order.v1", "order_id": "live-cma", "data_id": "cma_radar", "event_id": "20260701", "sample_starts": []string{"2026-07-01T00:00:00Z"}, "models": []string{model}, "region": map[string]any{"center_lon": 118, "center_lat": 32}, "visualization": map[string]any{"models": []string{model}}}
	verify := os.Getenv("NIB_REPLAY_VERIFY") == "1"
	if verify {
		if len(files) < 26 {
			t.Fatal("need 26 scans")
		}
		order["verification"] = map[string]any{"models": []string{model}, "methods": []string{"mae"}}
	}
	w, _ := triggerDo(t, server, "POST", "/v1/orders", map[string]any{"order": order})
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	id := createTrigger(t, server, map[string]any{"package_id": "live-cma", "kind": "new_data", "poll_seconds": 5, "window_mode": "latest"})
	clock := os.Getenv("NIB_REPLAY_CLOCK") == "wall"
	if clock {
		go server.StartTriggers()
		t.Cleanup(func() { triggerDo(t, server, "POST", "/v1/control/stop", nil) })
	}
	now := time.Now()
	check := func(want string) {
		now = now.Add(6 * time.Second)
		if !clock {
			server.RunDueTriggersForTest(now)
		} else {
			start := time.Now()
			for {
				state := triggers(t, server)[0]
				stamp, _ := state["last_poll_at"].(string)
				polled, _ := time.Parse(time.RFC3339Nano, stamp)
				if polled.After(start) {
					break
				}
				if time.Since(start) > 45*time.Second {
					t.Fatal("poll timeout", state)
				}
				time.Sleep(250 * time.Millisecond)
			}
		}
		tr := triggers(t, server)[0]
		t.Log(tr["last_outcome"], tr["last_start"], tr["last_run_id"], tr["last_error"])
		if tr["last_outcome"] != want {
			t.Fatalf("want %s: %v", want, tr)
		}
		if want != "started" {
			return
		}
		for i := 0; i < 200; i++ {
			_, job := triggerDo(t, server, "GET", "/v1/jobs/"+tr["last_run_id"].(string), nil)
			switch job["status"] {
			case "succeeded":
				t.Log("forecast and map succeeded")
				return
			case "failed", "partial":
				t.Fatal(job["error"], job["stage"])
			}
			time.Sleep(time.Second)
		}
		t.Fatal("timeout")
	}
	put := func(i int, partial bool) {
		b, err := os.ReadFile(files[i])
		if err != nil {
			t.Fatal(err)
		}
		if partial {
			b = b[:len(b)/2]
		}
		name := filepath.Base(files[i])
		if verify {
			// Simulate midnight using renamed copies, with unchanged CREF payloads.
			obs := time.Date(2026, 7, 1, 23, 30, 0, 0, time.UTC).Add(time.Duration(i) * 6 * time.Minute)
			name = fmt.Sprintf("Z_RADA_C_BABJ_%s_P_DOR_ACHN_CREF_%s.bin", obs.Add(6*time.Minute).Format("20060102150405"), obs.Format("20060102_150405"))
		}
		if err = os.WriteFile(filepath.Join(input, name), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	check("waiting")
	for i := 0; i < 5; i++ {
		put(i, false)
		check("waiting")
	}
	put(5, true)
	check("waiting")
	put(5, false)
	check("started")
	put(5, false)
	check("skipped")
	if verify {
		first := triggers(t, server)[0]
		t.Log(first)
		if first["last_init"] != "2026-07-02T00:00:00Z" || first["pending_checks"] == nil {
			t.Fatal(first)
		}
		id := first["last_run_id"].(string)
		dir := filepath.Join(cfg.Paths.Runs, id)
		digest := func() [32]byte {
			b, e := os.ReadFile(filepath.Join(dir, "forecasts", model, "fields.npz"))
			if e != nil {
				t.Fatal(e)
			}
			return sha256.Sum256(b)
		}
		before := digest()
		server = handler.NewServer(cfg)
		server.Resources.Data["cma_radar"].Container.Image = "nib-reader-cma-radar:desktop-live-v2"
		for i := 6; i < 26; i++ {
			put(i, false)
		}
		check("started")
		for i := 0; i < 160; i++ {
			state := triggers(t, server)[0]
			if state["verification_error"] != nil {
				t.Fatal(state)
			}
			if state["verified_run"] == id {
				matches, _ := filepath.Glob(filepath.Join(dir, "diagnostics", "verification", "*", "verify.sqlite"))
				if len(matches) != 1 || digest() != before {
					t.Fatal("missing verification or changed forecast", matches)
				}
				t.Log("verified unchanged forecast", matches)
				check("skipped")
				return
			}
			time.Sleep(time.Second)
		}
		t.Fatal("verification timeout")
	}
	if clock {
		put(6, false)
		check("started")
		check("skipped")
		return
	}
	put(7, false)
	check("skipped")
	for _, enabled := range []bool{false, true} {
		w, _ := triggerDo(t, server, "PATCH", "/v1/triggers/"+id, map[string]any{"enabled": enabled})
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		if !enabled {
			put(6, false)
			check("skipped")
		}
	}
	check("started")
	check("skipped")
}
