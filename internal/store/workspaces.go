package store

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

var ErrLastOwner = errors.New("assign another active workspace owner first")
var workspaceSlug = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")

type WorkspaceMember struct {
	Email       string `json:"email"`
	DisplayName string `json:"displayName"`
	RoleID      string `json:"roleId"`
	Version     int64  `json:"version"`
	Enabled     bool   `json:"enabled"`
}

type WorkspaceMembers struct {
	Members []WorkspaceMember `json:"members"`
	Roles   []ApplicationRole `json:"roles"`
}

type WorkspaceChange struct {
	ID, ActorID, RequestID, SourceIP string
}

func validWorkspaceID(id string) bool {
	var uuid pgtype.UUID
	return len(id) == 36 && uuid.Scan(id) == nil && uuid.String() == strings.ToLower(id)
}

func initialWorkspacePolicy(unrestricted bool) model.WorkspacePolicy {
	return model.WorkspacePolicy{Unrestricted: unrestricted, AllowedNetworks: []string{}, AllowedPorts: []string{}, AllowedDomains: []string{}}
}

// Serialize with account edits. READ COMMITTED takes a fresh snapshot after the advisory lock.
func (store *Store) SaveWorkspace(ctx context.Context, change WorkspaceChange, name, slug, ownerEmail string, unrestricted bool) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 120 || strings.ContainsRune(name, 0) {
		return "", errors.New("workspace name must contain 1 to 120 bytes")
	}
	err := pgx.BeginFunc(ctx, store.Pool, func(tx pgx.Tx) error {
		if err := lockAccessManagement(ctx, tx); err != nil {
			return err
		}
		allowed, err := isPlatformAdministrator(ctx, tx, change.ActorID)
		if err != nil {
			return err
		}
		if !allowed {
			return ErrForbidden
		}
		if change.ID != "" {
			if !validWorkspaceID(change.ID) {
				return ErrNotFound
			}
			tag, err := tx.Exec(ctx, "UPDATE applications SET name=$2, version=version+1, updated_at=now() WHERE id=$1", change.ID, name)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return ErrNotFound
			}
			return insertAuditLog(ctx, tx, change.ActorID, "workspace.rename", "application", change.ID, change.RequestID, change.SourceIP, map[string]any{"name": name})
		}
		if !workspaceSlug.MatchString(slug) {
			return errors.New("invalid workspace slug")
		}
		email, err := normalizeEmail(ownerEmail)
		if err != nil {
			return err
		}
		change.ID, err = randomUUID()
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "INSERT INTO applications (id,name,slug,created_by,policy) VALUES ($1,$2,$3,$4,$5)", change.ID, name, slug, change.ActorID, initialWorkspacePolicy(unrestricted))
		if isUniqueViolation(err) {
			return ErrConflict
		}
		if err != nil {
			return err
		}
		var owner string
		err = tx.QueryRow(ctx, "UPDATE users SET version=version+1, updated_at=now() WHERE email=$1 AND disabled_at IS NULL RETURNING id", email).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) {
			return errors.New("an active owner account is required")
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO application_memberships (application_id,user_id,role_id) VALUES ($1,$2,$3)", change.ID, owner, applicationOwnerRoleID); err != nil {
			return err
		}
		return insertAuditLog(ctx, tx, change.ActorID, "workspace.create", "application", change.ID, change.RequestID, change.SourceIP, map[string]any{"name": name, "slug": slug, "ownerId": owner, "unrestricted": unrestricted})
	})
	return change.ID, err
}

func requireMemberAccess(ctx context.Context, tx pgx.Tx, actorID, id string) error {
	if !validWorkspaceID(id) {
		return ErrNotFound
	}
	allowed, err := hasApplicationPermission(ctx, tx, actorID, id, "members.write")
	if err != nil {
		return err
	}
	if !allowed {
		return ErrForbidden
	}
	var exists bool
	if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM applications a JOIN users u ON u.id=$2 AND u.disabled_at IS NULL WHERE a.id=$1)", id, actorID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrNotFound
	}
	return nil
}

func (store *Store) WorkspaceMembers(ctx context.Context, actorID, id string) (WorkspaceMembers, error) {
	var result WorkspaceMembers
	err := pgx.BeginTxFunc(ctx, store.Pool, pgx.TxOptions{AccessMode: pgx.ReadOnly, IsoLevel: pgx.RepeatableRead}, func(tx pgx.Tx) error {
		if err := requireMemberAccess(ctx, tx, actorID, id); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
           SELECT u.email, u.display_name, m.role_id, u.version, u.disabled_at IS NULL
           FROM application_memberships m JOIN users u ON u.id=m.user_id
           WHERE m.application_id=$1 ORDER BY u.email`, id)
		if err != nil {
			return err
		}
		result.Members, err = pgx.CollectRows(rows, pgx.RowToStructByPos[WorkspaceMember])
		return err
	})
	if err != nil {
		return result, err
	}
	result.Roles, err = store.listApplicationRoles(ctx)
	return result, err
}

func (store *Store) SetWorkspaceMember(ctx context.Context, change WorkspaceChange, email, roleID string, version int64) error {
	email, err := normalizeEmail(email)
	if err != nil {
		return err
	}
	if version < 0 || (version == 0 && roleID == "") {
		return errors.New("invalid membership version")
	}
	return pgx.BeginFunc(ctx, store.Pool, func(tx pgx.Tx) error {
		if err := lockAccessManagement(ctx, tx); err != nil {
			return err
		}
		if err := requireMemberAccess(ctx, tx, change.ActorID, change.ID); err != nil {
			return err
		}
		var userID, oldRole string
		var current int64
		var enabled bool
		err := tx.QueryRow(ctx, `
          SELECT u.id,u.version,u.disabled_at IS NULL,COALESCE(m.role_id::text,'')
          FROM users u LEFT JOIN application_memberships m ON m.user_id=u.id AND m.application_id=$1
          WHERE u.email=$2 FOR UPDATE OF u`, change.ID, email).Scan(&userID, &current, &enabled, &oldRole)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if oldRole == "" {
			current = 0
		}
		if version != current {
			return ErrStaleVersion
		}
		if roleID == "" {
			_, err = tx.Exec(ctx, "DELETE FROM application_memberships WHERE application_id=$1 AND user_id=$2", change.ID, userID)
			if err != nil {
				return err
			}
		} else {
			if !enabled {
				return errors.New("an active account is required")
			}
			tag, err := tx.Exec(ctx, `
              INSERT INTO application_memberships (application_id,user_id,role_id)
              SELECT $1,$2,id FROM roles WHERE id::text=$3 AND scope='application'
              ON CONFLICT (application_id,user_id) DO UPDATE SET role_id=EXCLUDED.role_id`, change.ID, userID, roleID)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return errors.New("invalid workspace role")
			}
		}
		if enabled && oldRole == applicationOwnerRoleID {
			if err := ensureOwners(ctx, tx, []string{change.ID}); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE users SET version=version+1, updated_at=now() WHERE id=$1", userID); err != nil {
			return err
		}
		return insertAuditLog(ctx, tx, change.ActorID, "workspace.member", "application", change.ID, change.RequestID, change.SourceIP, map[string]any{"userId": userID, "previousRoleId": oldRole, "roleId": roleID})
	})
}

// Only check previously owned workspaces so unrelated legacy data cannot block an edit.
func ensureOwners(ctx context.Context, tx pgx.Tx, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	var missing bool
	err := tx.QueryRow(ctx, `
        SELECT EXISTS (
            SELECT 1 FROM applications a WHERE a.id=ANY($1::text[]::uuid[])
            AND NOT EXISTS (
                SELECT 1 FROM application_memberships m JOIN users u ON u.id=m.user_id
                WHERE m.application_id=a.id AND m.role_id=$2 AND u.disabled_at IS NULL
            )
        )`, ids, applicationOwnerRoleID).Scan(&missing)
	if err != nil {
		return err
	}
	if missing {
		return ErrLastOwner
	}
	return nil
}
