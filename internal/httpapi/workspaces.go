package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/afdaan/proxy-manager/internal/store"
)

func workspaceChange(r *http.Request) store.WorkspaceChange {
	auth := r.Context().Value(authContextKey{}).(authContext)
	return store.WorkspaceChange{ID: r.PathValue("workspaceID"), ActorID: auth.Session.User.ID, RequestID: requestIDFromContext(r.Context()), SourceIP: clientIP(r)}
}

func (server Server) createWorkspace(w http.ResponseWriter, r *http.Request) {
	var input struct{ Name, Slug, OwnerEmail string }
	if err := decodeJSON(w, r, &input, 4096); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	id, err := server.Store.SaveWorkspace(r.Context(), workspaceChange(r), input.Name, strings.TrimSpace(input.Slug), input.OwnerEmail)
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
	_, err := server.Store.SaveWorkspace(r.Context(), workspaceChange(r), input.Name, "", "")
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
