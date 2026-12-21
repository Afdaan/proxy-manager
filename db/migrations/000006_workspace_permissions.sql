INSERT INTO permissions (name, description) VALUES ('proxy_hosts.delete', 'Delete proxy hosts');
INSERT INTO role_permissions (role_id, permission_name)
SELECT id, 'proxy_hosts.delete' FROM roles
WHERE (scope = 'application' AND name IN ('Owner', 'Security administrator'))
   OR (scope = 'platform' AND name = 'Platform administrator');

DELETE FROM role_permissions
WHERE permission_name = 'deployments.write'
  AND role_id IN (SELECT id FROM roles WHERE scope = 'application');
