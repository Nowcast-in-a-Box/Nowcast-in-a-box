package platform

import (
	"strings"
	"testing"
)

func TestWindowsPickerEmitsUTF8(t *testing.T) {
	command := windowsPickCommand()
	script := strings.Join(command.Args, " ")
	if !strings.Contains(script, "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)") {
		t.Fatal("Windows folder picker must emit UTF-8 paths")
	}
}
