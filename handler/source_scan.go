package handler

import (
	"compress/bzip2"
	"encoding/binary"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var crefStamp = regexp.MustCompile(`(?i)^Z_RADA_C_[^_]+_[0-9]{14}_P_DOR_[^_]+_CREF_([0-9]{8})_([0-9]{6})\.bin$`)
var sriStamp = regexp.MustCompile(`(?i)^dpc_sri\.([0-9]{12})\.tiff?$`)

func (s *Server) handleSourceScan(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("dataset")
	if !s.knownReader(id) {
		runtimeError(w, 404, fmt.Errorf("unknown reader"))
		return
	}
	root := s.dataRoot(id)
	if !validReaderRoot(root) {
		runtimeError(w, 422, fmt.Errorf("save a local folder first"))
		return
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		runtimeError(w, 422, err)
		return
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		runtimeError(w, 422, fmt.Errorf("folder is inaccessible"))
		return
	}
	files, duplicates, invalid, visited := 0, 0, 0, 0
	var first, last time.Time
	var sample string
	times := map[time.Time]bool{}
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if r.Context().Err() != nil {
			return r.Context().Err()
		}
		visited++
		if visited > 100000 {
			return fmt.Errorf("scan exceeds 100,000 entries. Choose a smaller folder")
		}
		if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".") {
			if path != root && d.IsDir() && strings.HasPrefix(d.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		files++
		var stamp time.Time
		switch id {
		case arcoData:
			if len(d.Name()) != len("2006-01-02T1504.npy") || !strings.HasSuffix(d.Name(), ".npy") {
				return nil
			}
			stamp, err = time.Parse("2006-01-02T1504.npy", d.Name())
		case "cma_radar":
			m := crefStamp.FindStringSubmatch(d.Name())
			if m == nil {
				return nil
			}
			stamp, err = time.Parse("20060102150405", m[1]+m[2])
		case "dpc_sri_geotiff":
			m := sriStamp.FindStringSubmatch(d.Name())
			if m == nil {
				return nil
			}
			stamp, err = time.Parse("200601021504", m[1])
		default:
			return nil
		}
		if err != nil {
			invalid++
			return nil
		}
		if times[stamp] {
			duplicates++
			return nil
		}
		times[stamp] = true
		if first.IsZero() || stamp.Before(first) {
			first = stamp
		}
		if stamp.After(last) {
			last = stamp
			sample = path
		}
		return nil
	})
	if err != nil {
		runtimeError(w, 422, err)
		return
	}
	result := map[string]any{"files": files, "frames": len(times), "duplicates": duplicates, "invalid": invalid}
	if len(times) > 0 {
		result["first"] = first
		result["last"] = last
		result["sample"] = filepath.Base(sample)
		step := 6 * time.Minute
		if id == "dpc_sri_geotiff" || id == arcoData {
			step = 5 * time.Minute
		}
		aligned := true
		for t := range times {
			if t.Sub(first)%step != 0 {
				aligned = false
			}
		}
		if aligned {
			result["expected"] = int(last.Sub(first)/step) + 1
		}
		if id == "cma_radar" {
			grid, err := crefThumbnail(sample)
			if err != nil {
				result["warning"] = err.Error()
			} else {
				result["grid"] = grid
			}
		}
	}
	writeJSON(w, 200, result)
}

// Match adapters/cma_radar/source.py. Reduce each block to its maximum echo
// for display only. Preserve north-to-south row order and skip negative flags.
func crefThumbnail(path string) (map[string]any, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var h [256]byte
	if _, err = io.ReadFull(f, h[:]); err != nil {
		return nil, err
	}
	le := binary.LittleEndian
	x, y := int(le.Uint32(h[148:])), int(le.Uint32(h[152:]))
	if x < 1 || y < 1 || x > 16000 || y > 16000 || x*y > 64000000 {
		return nil, fmt.Errorf("invalid or oversized CREF grid")
	}
	var src io.Reader = io.LimitReader(f, 129<<20)
	switch le.Uint16(h[166:]) {
	case 1:
		src = bzip2.NewReader(src)
	case 0:
	default:
		return nil, fmt.Errorf("unsupported CREF compression")
	}
	step := max(1, (max(x, y)+479)/480)
	width, height := (x+step-1)/step, (y+step-1)/step
	pixels := make([]byte, width*height)
	line := make([]byte, 2*x)
	for j := 0; j < y; j++ {
		if _, err = io.ReadFull(src, line); err != nil {
			return nil, fmt.Errorf("CREF payload: %w", err)
		}
		for i := 0; i < x; i++ {
			v := int(int16(le.Uint16(line[i*2:])))
			if v < 0 {
				continue
			}
			idx := j/step*width + i/step
			pixels[idx] = max(pixels[idx], byte(min(255, 1+v/10)))
		}
	}
	if n, e := src.Read(line[:1]); n != 0 || e != io.EOF {
		return nil, fmt.Errorf("unexpected CREF payload length or checksum")
	}
	return map[string]any{"width": width, "height": height, "cols": x, "rows": y, "pixels": pixels}, nil
}
