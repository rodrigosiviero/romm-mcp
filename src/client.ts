/**
 * RomM API client - handles all HTTP communication with the RomM instance.
 */

const DEBUG = process.env.ROMM_DEBUG === "1" || process.env.ROMM_DEBUG === "true";

const BASE_URL = process.env.ROMM_BASE_URL || "";
const API_KEY = process.env.ROMM_API_KEY || "";

if (DEBUG) {
  console.error("[romm-client] INIT — BASE_URL:", BASE_URL ? `${BASE_URL.substring(0, 30)}...` : "(empty)");
  console.error("[romm-client] INIT — API_KEY:", API_KEY ? `${API_KEY.substring(0, 8)}...` : "(empty)");
}

if (!BASE_URL) {
  console.error("Error: ROMM_BASE_URL environment variable is required");
  process.exit(1);
}
if (!API_KEY) {
  console.error("Error: ROMM_API_KEY environment variable is required");
  process.exit(1);
}

function formFields(fields: Record<string, string | undefined>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(key, value);
  }
  return form;
}

export class RomMClient {
  private baseUrl: string;
  private apiKey: string;

  constructor(baseUrl?: string, apiKey?: string) {
    this.baseUrl = (baseUrl || BASE_URL).replace(/\/+$/, "");
    this.apiKey = apiKey || API_KEY;
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string> || {}),
    };

    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    if (options.body && typeof options.body === "string") {
      headers["Content-Type"] = "application/json";
    }

    if (DEBUG) {
      console.error(`[romm-client] → ${options.method || "GET"} ${url}`);
      if (options.body) {
        const bodyPreview = typeof options.body === "string" ? options.body.substring(0, 500) : String(options.body);
        console.error(`[romm-client] → Body: ${bodyPreview}`);
      }
    }

    const startTime = Date.now();
    let resp: Response;

    try {
      resp = await fetch(url, { ...options, headers });
    } catch (fetchErr: any) {
      if (DEBUG) {
        console.error(`[romm-client] ✗ FETCH ERROR after ${Date.now() - startTime}ms:`, fetchErr.message);
        console.error(`[romm-client] ✗ URL was: ${url}`);
        console.error(`[romm-client] ✗ Possible causes: RomM not reachable, DNS failure, wrong URL, timeout`);
      }
      throw new Error(`RomM API fetch failed: ${fetchErr.message} [${options.method || "GET"} ${url}]`);
    }

    if (DEBUG) {
      console.error(`[romm-client] ← ${resp.status} ${resp.statusText} (${Date.now() - startTime}ms)`);
      const ct = resp.headers.get("content-type") || "(none)";
      console.error(`[romm-client] ← Content-Type: ${ct}`);
    }

    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      if (DEBUG) {
        console.error(`[romm-client] ✗ ERROR BODY: ${text.substring(0, 1000)}`);
      }
      throw new Error(`RomM API ${resp.status}: ${text || resp.statusText} [${options.method || "GET"} ${path}]`);
    }

    const ct = resp.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      return resp.json() as Promise<T>;
    }
    return resp.text() as unknown as T;
  }

  // ─── System ───────────────────────────────────────────────

  async heartbeat() {
    return this.request<any>("/api/heartbeat");
  }

  async stats() {
    return this.request<any>("/api/stats");
  }

  async getConfig() {
    return this.request<any>("/api/config");
  }

  // ─── Platforms ────────────────────────────────────────────

  async listPlatforms() {
    return this.request<any[]>("/api/platforms");
  }

  async getPlatform(id: number) {
    return this.request<any>(`/api/platforms/${id}`);
  }

  // ─── ROMs ─────────────────────────────────────────────────

  async browseRoms(params: {
    platform_id?: number;
    platform_ids?: number[];
    collection_id?: number;
    search_term?: string;
    limit?: number;
    offset?: number;
    order_by?: string;
    order_dir?: string;
    matched?: boolean;
    favorite?: boolean;
    duplicate?: boolean;
    missing?: boolean;
    playable?: boolean;
    genres?: string[];
    franchises?: string[];
    companies?: string[];
    regions?: string[];
    languages?: string[];
    group_by_meta_id?: boolean;
  } = {}) {
    const qs = new URLSearchParams({
      with_char_index: "false",
      with_rom_id_index: "false",
      with_provider_metadata: "false",
    });
    // Map platform_id -> platform_ids for API
    if (params.platform_id && !params.platform_ids) {
      qs.set("platform_ids", String(params.platform_id));
    }
    for (const [k, v] of Object.entries(params)) {
      if (k === "platform_id") continue; // handled above
      if (v !== undefined && v !== null && v !== "") {
        if (Array.isArray(v)) {
          for (const item of v) {
            qs.append(k, String(item));
          }
        } else {
          qs.set(k, String(v));
        }
      }
    }
    const query = qs.toString();
    return this.request<any>(`/api/roms${query ? `?${query}` : ""}`);
  }

  async getRom(id: number) {
    return this.request<any>(`/api/roms/${id}`);
  }

  async updateRomName(id: number, name: string) {
    return this.request<{ id: number; name: string }>(`/api/roms/${id}`, {
      method: "PUT",
      body: formFields({ name }),
    });
  }

  async setRomFavorite(id: number, favorite: boolean) {
    const user = await this.request<{ id: number } | null>("/api/users/me");
    if (!user || !Number.isSafeInteger(user.id) || user.id < 1) throw new Error("RomM did not identify the current user.");
    const collection = (await this.listCollections()).find(
      (c) => c.user_id === user.id && c.is_favorite === true,
    );
    if (!collection) throw new Error("No favorites collection for this user. Create it in RomM first.");
    await this.changeCollectionMembers(collection.id, [id], favorite ? "POST" : "DELETE");
  }

  async deleteRoms(ids: number[], confirm: boolean = false) {
    if (!confirm) throw new Error("Delete requires confirm=true. NEVER delete without explicit confirmation.");
    return this.request<any>(`/api/roms/delete`, {
      method: "POST",
      body: JSON.stringify({ roms: ids }),
    });
  }

  async downloadRomUrl(id: number, fileName: string) {
    return `${this.baseUrl}/api/roms/${id}/content/${encodeURIComponent(fileName)}`;
  }

  // ─── Search ───────────────────────────────────────────────

  async searchRoms(params: {
    rom_id?: number;
    query?: string;
    field?: string;
    limit?: number;
  }) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") {
        qs.set(k, String(v));
      }
    }
    return this.request<any>(`/api/search/roms?${qs.toString()}`);
  }

  // ─── Collections ──────────────────────────────────────────

  async listCollections(updatedAfter?: string) {
    const qs = updatedAfter ? `?${new URLSearchParams({ updated_after: updatedAfter })}` : "";
    return this.request<any[]>(`/api/collections${qs}`);
  }

  async getCollection(id: number) {
    return this.request<any>(`/api/collections/${id}`);
  }

  async createCollection({ name, description, rom_ids, is_public, is_favorite }: {
    name: string; description?: string; rom_ids?: number[]; is_public?: boolean; is_favorite?: boolean;
  }) {
    const query = new URLSearchParams();
    if (is_public !== undefined) query.set("is_public", String(is_public));
    if (is_favorite !== undefined) query.set("is_favorite", String(is_favorite));
    const col = await this.request<any>(`/api/collections${query.size ? `?${query}` : ""}`, {
      method: "POST",
      body: formFields({ name, description }),
    });
    if (!rom_ids?.length) return col;
    try {
      return await this.changeCollectionMembers(col.id, rom_ids, "POST");
    } catch (error) {
      throw new Error(`Collection ${col.id} was created, but adding its members failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async updateCollection(id: number, { name, description, is_public, rom_ids }: {
    name?: string; description?: string; is_public?: boolean; rom_ids?: number[];
  }) {
    if (name === undefined && description === undefined && is_public === undefined) {
      if (!rom_ids?.length) throw new Error("Provide collection metadata or ROM IDs to add.");
      return this.changeCollectionMembers(id, rom_ids, "POST");
    }
    // RomM requires a membership snapshot for metadata edits; it offers no conditional update.
    // ponytail: use the current visible IDs; concurrent edits to visible membership can race this update.
    const current = await this.getCollection(id);
    if (!Array.isArray(current.rom_ids) || !current.rom_ids.every((value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0)) {
      throw new Error("RomM did not return valid collection members; refusing to replace them.");
    }
    const query = is_public === undefined ? "" : `?is_public=${is_public}`;
    const col = await this.request<any>(`/api/collections/${id}${query}`, {
      method: "PUT",
      body: formFields({ name, description, rom_ids: JSON.stringify(current.rom_ids) }),
    });
    if (!rom_ids?.length) return col;
    try {
      return await this.changeCollectionMembers(id, rom_ids, "POST");
    } catch (error) {
      throw new Error(`Collection ${id} metadata was updated, but adding members failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async changeCollectionMembers(id: number, romIds: number[], method: "POST" | "DELETE") {
    return this.request<any>(`/api/collections/${id}/roms`, {
      method,
      body: JSON.stringify({ rom_ids: romIds }),
    });
  }

  async deleteCollection(id: number) {
    return this.request<any>(`/api/collections/${id}`, {
      method: "DELETE",
    });
  }

  async listSmartCollections() {
    return this.request<any[]>("/api/collections/smart");
  }

  async listVirtualCollections(type: string = "all", limit?: number) {
    const qs = new URLSearchParams();
    qs.set("type", type);
    if (limit) qs.set("limit", String(limit));
    const q = qs.toString();
    return this.request<any[]>(`/api/collections/virtual${q ? `?${q}` : ""}`);
  }

  // ─── Firmware ─────────────────────────────────────────────

  async listFirmware(platformId?: number) {
    const qs = platformId ? `?platform_id=${platformId}` : "";
    return this.request<any[]>(`/api/firmware${qs}`);
  }

  async getFirmware(id: number) {
    return this.request<any>(`/api/firmware/${id}`);
  }

  // ─── Saves ────────────────────────────────────────────────

  async listSaves(romId?: number) {
    const qs = romId ? `?rom_id=${romId}` : "";
    return this.request<any[]>(`/api/saves${qs}`);
  }

  async deleteSave(id: number) {
    return this.request<any>(`/api/saves/${id}`, { method: "DELETE" });
  }

  // ─── States ───────────────────────────────────────────────

  async listStates(romId?: number) {
    const qs = romId ? `?rom_id=${romId}` : "";
    return this.request<any[]>(`/api/states${qs}`);
  }

  async deleteState(id: number) {
    return this.request<any>(`/api/states/${id}`, { method: "DELETE" });
  }

  // ─── Screenshots ──────────────────────────────────────────

  async listScreenshots(romId?: number) {
    const qs = romId ? `?rom_id=${romId}` : "";
    return this.request<any[]>(`/api/screenshots${qs}`);
  }

  // ─── Notes ────────────────────────────────────────────────

  async listNotes(romId: number) {
    return this.request<any[]>(`/api/roms/${romId}/notes`);
  }

  async addNote(romId: number, data: { title?: string; content?: string }) {
    return this.request<any>(`/api/roms/${romId}/notes`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateNote(romId: number, noteId: number, data: { title?: string; content?: string }) {
    return this.request<any>(`/api/roms/${romId}/notes/${noteId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  async deleteNote(romId: number, noteId: number) {
    return this.request<any>(`/api/roms/${romId}/notes/${noteId}`, { method: "DELETE" });
  }

  // ─── Activity and discovery ────────────────────────────────

  async getActivity(romId?: number) {
    return this.request<{ rom_id: number; rom_name: string; username: string; started_at: string }[]>(
      romId === undefined ? "/api/activity" : `/api/activity/rom/${romId}`,
    );
  }

  async getPlayHistory(romId: number | undefined, limit: number, offset: number, deviceId?: string) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (romId !== undefined) query.set("rom_id", String(romId));
    if (deviceId !== undefined) query.set("device_id", deviceId);
    return this.request<{ rom_id: number; start_time: string; duration_ms: number }[]>(`/api/play-sessions?${query}`);
  }

  async getRecommendations(romId: number | undefined, limit: number) {
    const path = romId === undefined ? "/api/recommendations" : `/api/roms/${romId}/similar`;
    return this.request<{
      rom: { id: number; name: string; platform_display_name: string };
      reasons: { facet: string; value: string }[];
    }[]>(`${path}?limit=${limit}`);
  }

  // ─── Upload ───────────────────────────────────────────────

  async uploadRom(platformId: number, fileName: string, fileData: Buffer) {
    throw new Error("Upload not yet supported - use the RomM web UI for uploads");
  }

  // ─── Tasks ────────────────────────────────────────────────

  async queueScan(type: "quick" | "update") {
    return this.request<{ task_id: string; status: string }>("/api/tasks/scan", {
      method: "POST",
      body: JSON.stringify({ type }),
    });
  }

  async getTaskStatus(taskId: string) {
    return this.request<{ task_id: string; task_name: string; status: string }>(`/api/tasks/${encodeURIComponent(taskId)}`);
  }

  // ─── Devices ──────────────────────────────────────────────

  async listDevices() {
    return this.request<any[]>("/api/devices");
  }

  // ─── Users ────────────────────────────────────────────────

  async listUsers() {
    return this.request<any[]>("/api/users");
  }

  // ─── Feeds ────────────────────────────────────────────────

  async tinfoilFeed() {
    return this.request<any>("/api/feeds/tinfoil");
  }

  async webrcadeFeed() {
    return this.request<any>("/api/feeds/webrcade");
  }

  // ─── Netplay ──────────────────────────────────────────────

  async listNetplayRooms() {
    return this.request<any>("/api/netplay/list");
  }
}
