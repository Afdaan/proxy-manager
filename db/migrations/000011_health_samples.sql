CREATE TABLE health_samples (
    host_id UUID NOT NULL REFERENCES proxy_hosts(id) ON DELETE CASCADE,
    version BIGINT NOT NULL,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    latency_ms INTEGER NOT NULL,
    failures SMALLINT NOT NULL CHECK (failures BETWEEN 0 AND 3),
    status TEXT NOT NULL CHECK (status IN ('online','degraded','offline')),
    PRIMARY KEY (host_id, checked_at)
);
CREATE INDEX health_samples_retention ON health_samples (checked_at);
