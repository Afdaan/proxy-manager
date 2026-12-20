ALTER TABLE upstreams
    ADD COLUMN position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0);

WITH ordered AS (
    SELECT id,
           ROW_NUMBER() OVER (
               PARTITION BY proxy_host_id
               ORDER BY backup ASC, created_at, id
           ) - 1 AS pos
    FROM upstreams
)
UPDATE upstreams
SET position = ordered.pos
FROM ordered
WHERE upstreams.id = ordered.id;
