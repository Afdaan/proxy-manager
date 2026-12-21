ALTER TABLE gateway_state
    ADD COLUMN protected_networks TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN networks_version BIGINT NOT NULL DEFAULT 1;
