-- Preserve existing sites until an administrator reviews their backends.
ALTER TABLE applications ADD COLUMN policy JSONB;
ALTER TABLE applications ALTER COLUMN policy SET DEFAULT
    '{"allowedNetworks":[],"allowedPorts":[],"allowedDomains":[],"allowSSL":false}'::jsonb;
