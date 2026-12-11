package handler

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"syscall"
)

// Main holds the lifecycle lock from discovery through attach or owned startup.
func desktop(cfg Config, release func()) int {
	// Losing the parent's output pipe must not bypass guarded shutdown on EOF.
	brokenPipe := make(chan os.Signal, 1)
	signal.Notify(brokenPipe, syscall.SIGPIPE)
	defer signal.Stop(brokenPipe)
	session, err := discoverSession(cfg)
	if err == nil {
		if err := verifyDesktopSession(session); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Fprintf(os.Stdout, "token %s\n", session.Token)
		fmt.Fprintf(os.Stdout, "console %s/\n", session.URL)
		return 0
	}
	if !errors.Is(err, os.ErrNotExist) {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	// A public identity alone is insufficient, even for a matching config.
	if _, err := probeAddressTimeout(addressURL(cfg.Handler)); !errors.Is(err, errNotRunning) {
		fmt.Fprintf(os.Stderr, "cannot start desktop Handler at %s without a verified private session\n", addressURL(cfg.Handler))
		return 1
	}
	return serveOwned(cfg, release, true)
}

func verifyDesktopSession(session localSession) error {
	// Legacy discovery checks fewer identity fields than current discovery.
	if session.LegacyPath != "" {
		id, err := probeAddressTimeout(session.URL)
		if err != nil || id.InstanceID != session.InstanceID || id.ConfigID != session.ConfigID || id.URL != session.URL || id.ReviewURL != session.ReviewURL || id.State != "running" {
			return fmt.Errorf("cannot verify legacy Handler session")
		}
	}
	req, err := http.NewRequest(http.MethodGet, session.URL+"/v1/settings", nil)
	if err != nil {
		return err
	}
	if !IsLoopbackRequestHost(req.URL.Host) {
		return fmt.Errorf("cannot authenticate a non-loopback Handler address")
	}
	req.Header.Set("Authorization", "Bearer "+session.Token)
	client := localHTTPClient()
	defer client.CloseIdleConnections()
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("could not verify private Handler session (HTTP %d)", resp.StatusCode)
	}
	return nil
}

// One reader spans all server generations. A closed channel means parent EOF.
func desktopInput(input io.Reader) <-chan struct{} {
	requests := make(chan struct{})
	go func() {
		defer close(requests)
		scanner := bufio.NewScanner(input)
		for scanner.Scan() {
			if scanner.Text() == "close" {
				requests <- struct{}{}
			}
		}
		if err := scanner.Err(); err != nil {
			fmt.Fprintf(os.Stderr, "desktop stdin: %v\n", err)
		}
	}()
	return requests
}
