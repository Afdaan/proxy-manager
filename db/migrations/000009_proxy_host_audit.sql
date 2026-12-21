CREATE INDEX audit_logs_proxy_host_idx ON audit_logs(application_id, resource_id, id)
    WHERE resource_type = 'proxy_host';
