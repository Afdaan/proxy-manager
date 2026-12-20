package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"syscall"

	"github.com/afdaan/proxy-manager/internal/model"
)

type requestEntry struct {
	Site    string  `json:"site"`
	Host    string  `json:"host"`
	Time    string  `json:"time"`
	Method  string  `json:"method"`
	Status  int     `json:"status"`
	Seconds float64 `json:"seconds"`
}

func (handler HTTPHandler) requests(w http.ResponseWriter, r *http.Request) {
	domain, err := model.NormalizeDomain(r.PathValue("domain"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if !handler.Applier.Renderer.TrafficLogs {
		writeJSON(w, http.StatusOK, map[string]bool{"enabled": false})
		return
	}
	entries, err := recentRequests("/var/log/nginx/proxy-manager.log", domain)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("request log unavailable"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"enabled": true, "entries": entries})
}

// ponytail: read only the last 128 KiB of the current log. Use a log collector for history.
func recentRequests(path, domain string) ([]requestEntry, error) {
	entries := []requestEntry{}
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return entries, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("expected a regular log file")
	}
	size := min(info.Size(), 128<<10)
	data := make([]byte, size)
	offset := info.Size() - size
	if _, err := file.ReadAt(data, offset); err != nil {
		return nil, err
	}
	if offset > 0 {
		_, data, _ = bytes.Cut(data, []byte("\n"))
	}
	for len(entries) < 50 {
		end := bytes.LastIndexByte(data, '\n')
		if end < 0 {
			break
		}
		data = data[:end]
		line := data[bytes.LastIndexByte(data, '\n')+1:]
		var entry requestEntry
		if len(line) <= 2048 && json.Unmarshal(line, &entry) == nil && entry.Site == domain {
			entries = append(entries, entry)
		}
	}
	return entries, nil
}
