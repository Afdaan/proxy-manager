package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRecentRequestsBoundedPerHost(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	var log strings.Builder
	log.WriteString("{\"site\":\"old.example.com\"}\n")
	log.WriteString(strings.Repeat("x", 128<<10) + "\n")
	for i := 0; i < 55; i++ {
		fmt.Fprintf(&log, "{\"site\":\"app.example.com\",\"status\":%d}\n", 200+i)
	}
	log.WriteString("{\"site\":\"other.example.com\"}\ninvalid\n{\"site\":\"app.example.com\"}")
	if err := os.WriteFile(path, []byte(log.String()), 0600); err != nil {
		t.Fatal(err)
	}
	rows, err := recentRequests(path, "app.example.com")
	if err != nil || len(rows) != 50 || rows[0].Status != 254 || rows[49].Status != 205 {
		t.Fatalf("unexpected rows: %v %v", rows, err)
	}
	rows, err = recentRequests(path, "old.example.com")
	if err != nil || len(rows) != 0 {
		t.Fatal("read outside bounded tail")
	}
	if err := os.Symlink(path, path+".link"); err != nil {
		t.Fatal(err)
	}
	if _, err := recentRequests(path+".link", "app.example.com"); err == nil {
		t.Fatal("followed symlink")
	}
}
