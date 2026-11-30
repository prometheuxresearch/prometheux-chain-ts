import { toBlob, type Uploadable } from "../core/files.ts";
import { unwrapMessage } from "../core/http.ts";
import { APIResource } from "../core/resource.ts";
import type { Compute, JsonObject, Loose, RequestOptions } from "../core/types.ts";

export type Project = Loose<{
  id: string;
  name: string;
  description: string;
  author: string;
  to_persist: boolean;
  created_at: string | null;
  updated_at: string | null;
}>;

export interface SaveProjectParams {
  /** Omit to create a new project; pass an existing id to update it. */
  id?: string;
  name?: string;
  description?: string;
}

export interface CopyProjectParams {
  newName?: string;
  compute?: Compute;
}

export interface ImportProjectParams {
  /** Give the imported project a fresh id instead of reusing the exported one. */
  forceNewId?: boolean;
  compute?: Compute;
}

export interface CreateFromContextParams {
  /** Free-text description of the domain. */
  context: string;
  conceptNames?: string[];
  /** Attachments, e.g. `await fileFromPath("spec.pdf")`. */
  files?: Uploadable[];
}

export class Projects extends APIResource {
  readonly snapshots: Snapshots = new Snapshots(this.http);

  /**
   * Creates (no `id`) or updates a project and returns its id.
   *
   * The backend replaces the whole record, so on update any field you leave
   * out is read from the current project first and sent back unchanged.
   */
  async save(params: SaveProjectParams, options?: RequestOptions): Promise<string> {
    let { name, description } = params;
    if (params.id && (name === undefined || description === undefined)) {
      const current = await this.get(params.id, options);
      name ??= current?.name;
      description ??= current?.description;
    }
    const project: Record<string, unknown> = { id: params.id ?? null, name: name ?? null };
    if (description !== undefined) project.description = description;
    const data = await this.http.call<{ project_id?: string } | string>(
      "Project save",
      "POST",
      "/api/v1/projects/save",
      { body: { project } },
      options,
    );
    if (data && typeof data === "object") return data.project_id as string;
    return data;
  }

  list(options?: RequestOptions): Promise<Project[]> {
    return this.http.call("Project list", "GET", "/api/v1/projects/list", {}, options);
  }

  /** Loads one project; `null` when it does not exist. */
  get(id: string, options?: RequestOptions): Promise<Project | null> {
    return this.http.call(
      "Project load",
      "GET",
      "/api/v1/projects/load",
      { query: { project_id: id } },
      options,
    );
  }

  /** Permanently deletes a project and all of its resources. */
  async delete(id: string, options?: RequestOptions): Promise<void> {
    const envelope = await this.http.request(
      "POST",
      "/api/v1/projects/cleanup",
      {
        body: { project: { id } },
      },
      options,
    );
    unwrapMessage("Project delete", envelope);
  }

  copy(id: string, params: CopyProjectParams = {}, options?: RequestOptions): Promise<unknown> {
    const body: Record<string, unknown> = {
      project_id: id,
      new_project_name: params.newName ?? null,
    };
    if (params.compute) body.compute = params.compute;
    return this.http.call("Project copy", "POST", "/api/v1/projects/copy", { body }, options);
  }

  /** Exports one project as a JSON document that `import()` accepts. */
  export(id: string, options?: RequestOptions): Promise<JsonObject> {
    return this.http.call(
      "Project export",
      "POST",
      "/api/v1/projects/export-project",
      { body: { project_id: id } },
      options,
    );
  }

  import(
    exportData: JsonObject,
    params: ImportProjectParams = {},
    options?: RequestOptions,
  ): Promise<unknown> {
    assertExport(exportData);
    const body: Record<string, unknown> = {
      export_data: exportData,
      force_new_id: params.forceNewId ?? false,
    };
    if (params.compute) body.compute = params.compute;
    return this.http.call(
      "Project import",
      "POST",
      "/api/v1/projects/import-project",
      { body },
      options,
    );
  }

  /** Creates a project from free-text context and optional file attachments. */
  createFromContext(params: CreateFromContextParams, options?: RequestOptions): Promise<unknown> {
    const form = new FormData();
    form.set("context", params.context ?? "");
    form.set("concept_names", JSON.stringify(params.conceptNames ?? []));
    for (const file of params.files ?? []) {
      const { blob, filename } = toBlob(file);
      form.append("files", blob, filename);
    }
    return this.http.call(
      "Project create from context",
      "POST",
      "/api/v1/projects/create-from-context",
      { form },
      options,
    );
  }
}

export type Snapshot = Loose<{
  id: string;
  project_id: string;
  description: string | null;
  created_at: string;
}>;

export interface RestoreSnapshotParams {
  /** Snapshot the current state before restoring. Default `true`. */
  createSafetySnapshot?: boolean;
}

export class Snapshots extends APIResource {
  create(projectId: string, description?: string, options?: RequestOptions): Promise<unknown> {
    const body: Record<string, unknown> = { project_id: projectId };
    if (description !== undefined) body.description = description;
    return this.http.call(
      "Snapshot create",
      "POST",
      "/api/v1/projects/snapshots/create",
      { body },
      options,
    );
  }

  list(projectId: string, options?: RequestOptions): Promise<Snapshot[]> {
    return this.http.call(
      "Snapshot list",
      "GET",
      "/api/v1/projects/snapshots/list",
      { query: { project_id: projectId } },
      options,
    );
  }

  restore(
    projectId: string,
    snapshotId: string,
    params: RestoreSnapshotParams = {},
    options?: RequestOptions,
  ): Promise<unknown> {
    return this.http.call(
      "Snapshot restore",
      "POST",
      "/api/v1/projects/snapshots/restore",
      {
        body: {
          snapshot_id: snapshotId,
          project_id: projectId,
          create_safety_snapshot: params.createSafetySnapshot ?? true,
        },
      },
      options,
    );
  }

  async delete(projectId: string, snapshotId: string, options?: RequestOptions): Promise<void> {
    const envelope = await this.http.request(
      "POST",
      "/api/v1/projects/snapshots/delete",
      { body: { snapshot_id: snapshotId, project_id: projectId } },
      options,
    );
    unwrapMessage("Snapshot delete", envelope);
  }
}

export interface ImportTemplateParams {
  newName?: string;
  compute?: Compute;
}

export class Templates extends APIResource {
  /** Lists the marketplace templates. */
  list(options?: RequestOptions): Promise<unknown> {
    return this.http.call("Template list", "GET", "/api/v1/projects/list-templates", {}, options);
  }

  /** Creates a new project from a marketplace template. */
  import(
    templateId: string,
    params: ImportTemplateParams = {},
    options?: RequestOptions,
  ): Promise<unknown> {
    const body: Record<string, unknown> = { template_id: templateId };
    if (params.newName !== undefined) body.new_project_name = params.newName;
    if (params.compute) body.compute = params.compute;
    return this.http.call(
      "Template import",
      "POST",
      "/api/v1/projects/import-template",
      { body },
      options,
    );
  }
}

export class Workspace extends APIResource {
  /** Exports every project in the workspace. */
  export(options?: RequestOptions): Promise<JsonObject> {
    return this.http.call(
      "Workspace export",
      "POST",
      "/api/v1/projects/export-workspace",
      { body: {} },
      options,
    );
  }

  import(exportData: JsonObject, options?: RequestOptions): Promise<unknown> {
    assertExport(exportData);
    return this.http.call(
      "Workspace import",
      "POST",
      "/api/v1/projects/import-workspace",
      { body: { export_data: exportData } },
      options,
    );
  }
}

function assertExport(exportData: unknown): void {
  if (!exportData || typeof exportData !== "object" || Array.isArray(exportData)) {
    throw new TypeError("exportData must be a non-empty object");
  }
  if (Object.keys(exportData).length === 0) {
    throw new TypeError("exportData must be a non-empty object");
  }
}
