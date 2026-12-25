package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/afdaan/proxy-manager/internal/store"
)

func (r *Reconciler) Monitor(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		round, cancel := context.WithTimeout(ctx, 55*time.Second)
		if err := r.monitorRound(round); err != nil && ctx.Err() == nil {
			slog.Warn("health monitor", "error", err)
		}
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (r *Reconciler) monitorRound(ctx context.Context) error {
	if _, err := r.Store.Pool.Exec(ctx, "DELETE FROM health_samples WHERE checked_at < now()-interval '7 days'"); err != nil {
		return err
	}
	targets, err := r.Store.MonitorTargets(ctx)
	if err != nil {
		return err
	}
	certs := make(map[string]CertificateInfo)
	var mu sync.Mutex
	var wg sync.WaitGroup
	workers := make(chan struct{}, 4)
	for _, t := range targets {
		if ctx.Err() != nil {
			break
		}
		workers <- struct{}{}
		wg.Go(func() {
			defer func() { <-workers }()
			if t.Automatic {
				certCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
				info, err := r.CertificateStatus(certCtx, t.Domain)
				cancel()
				if err == nil {
					mu.Lock()
					certs[t.ID+":"+t.Domain] = info
					mu.Unlock()
				}
			}
			if len(t.URLs) == 0 {
				return
			}
			var latency int64
			online := 0
			for _, raw := range t.URLs {
				if ctx.Err() != nil {
					return
				}
				result := probe(ctx, t.Domain, raw)
				latency = max(latency, result.Latency)
				if result.Status == "online" {
					online++
				}
			}
			if err := r.Store.RecordHealth(ctx, t, online, latency); err != nil && ctx.Err() == nil {
				slog.Warn("save health sample", "error", err)
			}
		})
	}
	wg.Wait()
	r.certificates.Store(&certs)
	return ctx.Err()
}

func (s Server) operations(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(authContextKey{}).(authContext).Session.User.ID
	hosts, err := s.Store.Operations(r.Context(), user, r.URL.Query().Get("workspaceId"))
	if s.writeProxyHostError(w, r, err) {
		return
	}
	type item struct {
		store.OperationHost
		Certificate *CertificateInfo `json:"certificateInfo,omitempty"`
	}
	result := make([]item, len(hosts))
	var certs map[string]CertificateInfo
	if s.Reconciler != nil {
		if snapshot := s.Reconciler.certificates.Load(); snapshot != nil {
			certs = *snapshot
		}
	}
	for i, h := range hosts {
		result[i].OperationHost = h
		if info, ok := certs[h.ID+":"+h.PrimaryDomain]; ok && h.TLSMode == "automatic" {
			result[i].Certificate = &info
		}
	}
	writeJSON(w, 200, map[string]any{"hosts": result})
}
