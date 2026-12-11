package handler_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler"
)

func desktopCommand(t *testing.T, cfg handler.Config) *exec.Cmd {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestServeCLIChild$", "--", "desktop", "-config", cfg.Source)
	cmd.Env = append(os.Environ(), "NIB_TEST_SERVE_CHILD=1")
	cmd.Stderr = os.Stderr
	return cmd
}

func desktopOwner(t *testing.T, cfg handler.Config) (*exec.Cmd, io.WriteCloser, *bufio.Reader) {
	t.Helper()
	cmd := desktopCommand(t, cfg)
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	lines := bufio.NewReader(output)
	if line, err := lines.ReadString('\n'); err != nil || !strings.HasPrefix(line, "token ") || strings.TrimSpace(strings.TrimPrefix(line, "token ")) == "" {
		t.Fatalf("desktop control token %q: %v", line, err)
	}
	if line, err := lines.ReadString('\n'); err != nil || line != fmt.Sprintf("console http://127.0.0.1:%d/\n", cfg.Handler.Port) {
		t.Fatalf("desktop readiness %q: %v", line, err)
	}
	return cmd, input, lines
}

func TestDesktopAttachAndOwnerEOF(t *testing.T) {
	isolatedInstall(t)
	cfg := writeInstallConfig(t)
	cmd, stdin, stdout := desktopOwner(t, cfg)
	path, record := singletonRecord(t)
	// A different binary normally triggers replacement. Desktop must attach only.
	record["binary_sha256"] = "older-build"
	save := func() {
		t.Helper()
		data, err := json.Marshal(record)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save()
	attach := desktopCommand(t, writeInstallConfig(t))
	attach.Stdin = strings.NewReader("close\n")
	output, err := attach.Output()
	expected := fmt.Sprintf("token %s\nconsole %s/\n", record["token"], record["url"])
	if err != nil || string(output) != expected {
		t.Fatalf("attach output %q: %v", output, err)
	}
	_, after := singletonRecord(t)
	if after["pid"] != record["pid"] || after["instance_id"] != record["instance_id"] || after["binary_sha256"] != "older-build" {
		t.Fatal("attach changed the original session")
	}
	record["token"] = "stale-token"
	save()
	for _, missing := range []bool{false, true} {
		if missing {
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
		}
		if output, err := desktopCommand(t, cfg).Output(); err == nil || len(output) != 0 {
			t.Fatalf("unverified attach announced readiness %q: %v", output, err)
		}
		waitForIdentity(t, cfg)
	}
	if err := stdin.Close(); err != nil {
		t.Fatal(err)
	}
	if output, err := io.ReadAll(stdout); err != nil || len(output) != 0 {
		t.Fatalf("unexpected owner output %q: %v", output, err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
}

func TestDesktopBusyAndCloseAfterRestart(t *testing.T) {
	isolatedInstall(t)
	cfg := writeInstallConfig(t)
	cmd, stdin, stdout := desktopOwner(t, cfg)
	path, record := singletonRecord(t)
	// A prior diagnostic record that cannot be reconciled must block shutdown.
	dir := filepath.Join(cfg.Paths.Runs, "test", "logs", "diagnostics-test")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	status := filepath.Join(dir, "status.json")
	if err := os.WriteFile(status, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(stdin, "close\n"); err != nil {
		t.Fatal(err)
	}
	if line, err := stdout.ReadString('\n'); err != nil || !strings.HasPrefix(line, "busy invalid prior diagnostic status") {
		t.Fatalf("refusal %q: %v", line, err)
	}
	if err := os.Remove(status); err != nil {
		t.Fatal(err)
	}
	url := record["url"].(string)
	req, err := http.NewRequest(http.MethodPost, url+"/v1/control/restart", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", url)
	req.Header.Set("Authorization", "Bearer "+record["token"].(string))
	client := http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("restart returned %d", resp.StatusCode)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		raw, err := os.ReadFile(path)
		var next map[string]any
		if err == nil && json.Unmarshal(raw, &next) == nil && next["instance_id"] != record["instance_id"] {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("restart did not publish a new session")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := io.WriteString(stdin, "close\n"); err != nil {
		t.Fatal(err)
	}
	if output, err := io.ReadAll(stdout); err != nil || len(output) != 0 {
		t.Fatalf("unexpected output after restart %q: %v", output, err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("owned session survived close: %v", err)
	}
}

func TestDesktopParentExitBeforeReadiness(t *testing.T) {
	isolatedInstall(t)
	cfg := writeInstallConfig(t)
	cmd := desktopCommand(t, cfg)
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	reader.Close()
	defer writer.Close()
	cmd.Stdout, cmd.Stderr = writer, writer
	// The parent has exited: stdin is EOF and both output pipes have no reader.
	if err := cmd.Run(); err != nil {
		t.Fatalf("parent exit interrupted graceful shutdown: %v", err)
	}
}
