CREATE INDEX audit_logs_gateway_trigger_idx ON audit_logs(resource_id)
    WHERE action = 'deployment.create' AND resource_type = 'deployment';
CREATE INDEX audit_logs_deleted_host_idx ON audit_logs(resource_id)
    WHERE action = 'proxy_host.delete' AND resource_type = 'proxy_host';
