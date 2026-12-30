package console

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// The offline console is served by the Handler itself: orders saved on this
// machine can be listed and started without the Hub. Forecast and verification
// results stay in the diagnostics viewer behind /v1/runs/{id}/files/.

//go:embed console_page.html
var consolePage string

//go:embed workspace.js
var workspaceScript string

//go:embed desktop.js
var desktopScript string

//go:embed console_assets/fonts
var consoleFonts embed.FS

//go:embed console_assets/workspace.png console_assets/atmosphere.jpg console_assets/nib-dark.png console_assets/theme.css console_assets/brand.png console_assets/*.svg
var desktopArt embed.FS

func ServeDesktopArt(w http.ResponseWriter, r *http.Request) {
	http.ServeFileFS(w, r, desktopArt, "console_assets/"+r.PathValue("asset"))
}

//go:embed console_assets/overview.png
var overviewIcons []byte

func ServeOverviewIcons(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "image/png")
	_, _ = w.Write(overviewIcons)
}

//go:embed console_assets/logo.svg
var consoleLogo []byte

// handleConsole serves the offline control page with this session's token.
// The token lives in the no-store response only; the page keeps it in memory.
func ServePage(w http.ResponseWriter, token string) {
	page := strings.Replace(consolePage, `"__NIB_TOKEN__"`, strconv.Quote(token), 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "frame-src 'self'; frame-ancestors 'none'")
	_, _ = io.WriteString(w, page)
}

func ServeDesktopScript(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = io.WriteString(w, workspaceScript+"\n"+desktopScript)
}

// consoleFontNames are the embedded Source Sans 3 glyphs (SIL OFL 1.1) the
// console page loads from its CSS; the bytes are public so no token is
// required, but the loopback host check still applies.
var consoleFontNames = map[string]bool{
	"source-sans-3-latin-400-normal.woff2": true,
	"source-sans-3-latin-500-normal.woff2": true,
	"source-sans-3-latin-600-normal.woff2": true,
}

func ServeFont(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !consoleFontNames[name] {
		http.NotFound(w, r)
		return
	}
	body, err := consoleFonts.ReadFile("console_assets/fonts/" + name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	etag := `"` + hex.EncodeToString(sha256Of(body)[:16]) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "font/woff2")
	_, _ = w.Write(body)
}

// ServeLogo serves the embedded Hub mark used by the console rail.
func ServeLogo(w http.ResponseWriter, r *http.Request) {
	etag := `"` + hex.EncodeToString(sha256Of(consoleLogo)[:16]) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	_, _ = w.Write(consoleLogo)
}

func sha256Of(body []byte) []byte {
	digest := sha256.Sum256(body)
	return digest[:]
}
