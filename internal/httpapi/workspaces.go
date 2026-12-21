package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/afdaan/proxy-manager/internal/model"
	"github.com/afdaan/proxy-manager/internal/store"
)

func workspaceChange(r *http.Request) store.WorkspaceChange {
	auth := r.Context().Value(authContextKey{}).(authContext)
	return store.WorkspaceChange{ID: r.PathValue("workspaceID"), ActorID: auth.Session.User.ID, RequestID: requestIDFromContext(r.Context()), SourceIP: clientIP(r)}
}

func (server Server) createWorkspace(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name, Slug, OwnerEmail string
		Unrestricted           bool
	}
	if err := decodeJSON(w, r, &input, 4096); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	id, err := server.Store.SaveWorkspace(r.Context(), workspaceChange(r), input.Name, strings.TrimSpace(input.Slug), input.OwnerEmail, input.Unrestricted)
	if server.writeAccessError(w, r, err, "workspace slug is already taken") {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (server Server) renameWorkspace(w http.ResponseWriter, r *http.Request) {
	var input struct{ Name string }
	if err := decodeJSON(w, r, &input, 4096); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	_, err := server.Store.SaveWorkspace(r.Context(), workspaceChange(r), input.Name, "", "", false)
	if !server.writeWorkspaceError(w, r, err) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (server Server) workspaceMembers(w http.ResponseWriter, r *http.Request) {
	change := workspaceChange(r)
	result, err := server.Store.WorkspaceMembers(r.Context(), change.ActorID, change.ID)
	if !server.writeWorkspaceError(w, r, err) {
		writeJSON(w, http.StatusOK, result)
	}
}

func (server Server) setWorkspaceMember(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Email   string
		RoleID  *string
		Version *int64
	}
	if err := decodeJSON(w, r, &input, 4096); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.RoleID == nil || input.Version == nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "roleId and version are required")
		return
	}
	err := server.Store.SetWorkspaceMember(r.Context(), workspaceChange(r), input.Email, *input.RoleID, *input.Version)
	if !server.writeWorkspaceError(w, r, err) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (server Server) writeWorkspaceError(w http.ResponseWriter, r *http.Request, err error) bool {
	switch {
	case errors.Is(err, store.ErrForbidden):
		writeError(w, http.StatusForbidden, "permission_denied", "workspace access denied")
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "workspace or account not found")
	default:
		return server.writeAccessError(w, r, err, "workspace changed")
	}
	return true
}

func (server Server) workspacePolicy(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Policy  *model.WorkspacePolicy
		Version int64
	}
	if r.Method != http.MethodGet {
		if err := decodeJSON(w, r, &input, 65536); err != nil || input.Policy == nil || input.Version < 1 || input.Policy.AllowedNetworks == nil || input.Policy.AllowedPorts == nil || input.Policy.AllowedDomains == nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "policy lists and version are required")
			return
		}
	}
	result, err := server.Store.WorkspacePolicy(r.Context(), workspaceChange(r), input.Policy, input.Version, r.Method == http.MethodPut)
	switch {
	case errors.Is(err, store.ErrConflict):
		message := "Active hosts conflict with these restrictions. Preview again."
		if input.Policy != nil && input.Policy.Unrestricted && len(result.Conflicts) > 0 {
			message = "Fix or disable conflicting hosts first. " + strings.Join(result.Conflicts, "; ")
		}
		writeError(w, http.StatusConflict, "policy_conflict", message)
	case errors.Is(err, store.ErrStaleVersion):
		writeError(w, http.StatusConflict, "stale_version", "Workspace changed. Reload before saving.")
	case errors.Is(err, store.ErrValidation):
		writeError(w, http.StatusBadRequest, "invalid_policy", strings.TrimPrefix(err.Error(), store.ErrValidation.Error()+": "))
	default:
		if !server.writeWorkspaceError(w, r, err) {
			writeJSON(w, http.StatusOK, result)
		}
	}
}

func (server Server) gatewayNetworks(w http.ResponseWriter, r *http.Request) {
	var input *store.ProtectedNetworks
	if r.Method == http.MethodPut {
		input = &store.ProtectedNetworks{}
		if err := decodeJSON(w, r, input, 16384); err != nil || input.Networks == nil || input.Version < 1 {
			writeError(w, http.StatusBadRequest, "invalid_request", "networks and version are required")
			return
		}
	}
	result, err := server.Store.GatewayNetworks(r.Context(), workspaceChange(r), input)
	switch {
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "network_conflict", "Fix or disable conflicting hosts first. "+strings.TrimPrefix(err.Error(), store.ErrConflict.Error()+": "))
	case errors.Is(err, store.ErrStaleVersion):
		writeError(w, http.StatusConflict, "stale_version", "Protected IPs changed. Reopen the editor before saving.")
	case errors.Is(err, store.ErrValidation):
		writeError(w, http.StatusBadRequest, "invalid_network", strings.TrimPrefix(err.Error(), store.ErrValidation.Error()+": "))
	default:
		if !server.writeWorkspaceError(w, r, err) {
			writeJSON(w, http.StatusOK, result)
		}
	}
}
