#!/usr/bin/env node

/**
 * RomM MCP Server — MCP server for the RomM game/ROM management platform.
 *
 * Supports two transports:
 *   - stdio (default) — for local CLI usage
 *   - streamable-http — for Docker / remote / multi-client usage
 *
 * Set MCP_TRANSPORT=http to enable HTTP mode.
 */

import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { RomMClient } from "./client.js";

export const VERSION: string = createRequire(import.meta.url)("../package.json").version;

// ════════════════════════════════════════════════════════════
//  Shared: create and configure the MCP server with all tools
// ════════════════════════════════════════════════════════════

export function createServer(): McpServer {
  const DEBUG = process.env.ROMM_DEBUG === "1" || process.env.ROMM_DEBUG === "true";
  const READ_ONLY = process.env.ROMM_READ_ONLY === "1" || process.env.ROMM_READ_ONLY === "true";
  const client = new RomMClient();

  const server = new McpServer({
    name: "romm",
    version: VERSION,
  });

  if (DEBUG) {
    console.error("[romm-server] MCP server created, registering tools...");
    console.error(`[romm-server] READ_ONLY mode: ${READ_ONLY}`);
  }

  /**
   * Guard helper — blocks write operations when ROMM_READ_ONLY is enabled.
   * Call at the top of any tool handler that mutates state.
   */
  function requireWrite(): void {
    if (READ_ONLY) {
      throw new Error(
        "romm-mcp is running in READ_ONLY mode (ROMM_READ_ONLY=1). " +
        "Write operations are disabled. Remove the environment variable to enable mutations."
      );
    }
  }

  // ─── romm_stats ──────────────────────────────────────────

  server.tool("romm_stats", "Get RomM library statistics — total platforms, ROMs, saves, states, screenshots, and total file size.", {}, { readOnlyHint: true }, async () => {
    if (DEBUG) console.error("[romm-server] Tool called: romm_stats");
    const stats = await client.stats();
    if (DEBUG) console.error("[romm-server] romm_stats result received");
    const bytes = stats.TOTAL_FILESIZE_BYTES || 0;
    const gb = (bytes / (1024 ** 3)).toFixed(1);
    return {
      content: [{
        type: "text",
        text: [
          `📊 **RomM Library Stats**`,
          `Platforms: ${stats.PLATFORMS}`,
          `ROMs: ${stats.ROMS}`,
          `Saves: ${stats.SAVES}`,
          `States: ${stats.STATES}`,
          `Screenshots: ${stats.SCREENSHOTS}`,
          `Total Size: ${gb} GB`,
        ].join("\n"),
      }],
    };
  });

  // ─── romm_list_platforms ─────────────────────────────────

  server.tool("romm_list_platforms", "List all platforms in the RomM library with ROM counts, categories, and metadata.", {
    with_roms_only: z.boolean().optional().default(false).describe("Only show platforms that have ROMs"),
  }, { readOnlyHint: true }, async ({ with_roms_only }) => {
    const platforms = await client.listPlatforms();
    let filtered = platforms;
    if (with_roms_only) {
      filtered = platforms.filter((p: any) => p.rom_count > 0);
    }

    const lines = filtered.map((p: any) =>
      `• **${p.name}** (${p.slug}) — ${p.rom_count} ROMs  [${p.category || "Unknown"}]`
    );

    return {
      content: [{
        type: "text",
        text: [
          `🎮 **Platforms** (${filtered.length}${with_roms_only ? " with ROMs" : " total"})`,
          "",
          ...lines,
        ].join("\n"),
      }],
    };
  });

  // ─── romm_browse_roms ────────────────────────────────────

  server.tool("romm_browse_roms", "Browse and filter ROMs with pagination. Supports filtering by platform, collection, favorites, unmatched, and sorting.", {
    platform_id: z.number().optional().describe("Filter by platform ID"),
    collection_id: z.number().optional().describe("Filter by collection ID"),
    search_term: z.string().optional().describe("Search term to filter ROMs by name"),
    limit: z.number().optional().default(25).describe("Results per page (default 25, max 100)"),
    offset: z.number().optional().default(0).describe("Offset for pagination"),
    order_by: z.string().optional().describe("Sort field: name, size, rating, release_date"),
    order_dir: z.string().optional().describe("Sort direction: asc or desc"),
    matched: z.boolean().optional().describe("Filter by matched status"),
    favorite: z.boolean().optional().describe("Show only favorites"),
    duplicate: z.boolean().optional().describe("Show only duplicates"),
    missing: z.boolean().optional().describe("Show only missing ROMs"),
    playable: z.boolean().optional().describe("Show only playable (browser) ROMs"),
    genres: z.array(z.string()).optional().describe("Filter by genres"),
    companies: z.array(z.string()).optional().describe("Filter by companies"),
    regions: z.array(z.string()).optional().describe("Filter by regions"),
  }, { readOnlyHint: true }, async (params) => {
    const p: any = { ...params, limit: Math.min(params.limit || 25, 100) };
    if (params.platform_id) { p.platform_ids = [params.platform_id]; delete p.platform_id; }
    const result = await client.browseRoms(p);

    const items = result.items || result.data || result;
    const total = result.total || items.length;
    const roms = Array.isArray(items) ? items : [];

    const lines = roms.map((r: any) => {
      const platform = r.platform_display_name || r.platform_slug || "?";
      const size = r.fs_size_bytes ? `${(r.fs_size_bytes / (1024 ** 2)).toFixed(1)} MB` : "";
      const rating = r.metadatum?.average_rating ? `⭐${r.metadatum.average_rating}` : "";
      return `• [${r.id}] **${r.name || r.fs_name_no_tags}** (${platform}) ${size} ${rating}`;
    });

    return {
      content: [{
        type: "text",
        text: [
          `🕹️ **ROMs** (showing ${roms.length} of ${total}, offset ${params.offset || 0})`,
          "",
          ...lines,
          "",
          `Use offset=${(params.offset || 0) + roms.length} to see more.`,
        ].join("\n"),
      }],
    };
  });

  // ─── romm_get_rom ────────────────────────────────────────

  server.tool("romm_get_rom", "Get full details for a specific ROM by ID — metadata, genres, companies, file info, notes.", {
    id: z.number().describe("ROM ID"),
  }, { readOnlyHint: true }, async ({ id }) => {
    const rom = await client.getRom(id);

    const meta = rom.metadatum || {};
    const genres = (meta.genres || []).join(", ") || "N/A";
    const companies = (meta.companies || []).join(", ") || "N/A";
    const franchises = (meta.franchises || []).join(", ") || "N/A";
    const modes = (meta.game_modes || []).join(", ") || "N/A";
    const size = rom.fs_size_bytes ? `${(rom.fs_size_bytes / (1024 ** 2)).toFixed(1)} MB` : "N/A";
    const release = meta.first_release_date ? new Date(meta.first_release_date).toLocaleDateString() : "N/A";

    const lines = [
      `🎮 **${rom.name}**`,
      `ID: ${rom.id}`,
      `Platform: ${rom.platform_display_name || rom.platform_slug}`,
      `File: ${rom.fs_name} (${size})`,
      `Extension: ${rom.fs_extension}`,
      "",
      `📝 **Summary:** ${rom.summary || "No summary available"}`,
      "",
      `🏷️ **Genres:** ${genres}`,
      `🏢 **Companies:** ${companies}`,
      `🔗 **Franchises:** ${franchises}`,
      `👥 **Game Modes:** ${modes}`,
      `⭐ **Rating:** ${meta.average_rating || "N/A"}`,
      `📅 **Release:** ${release}`,
      `🎮 **Players:** ${meta.player_count || "N/A"}`,
    ];

    if (rom.youtube_video_id) {
      lines.push(`▶️ **YouTube:** https://youtube.com/watch?v=${rom.youtube_video_id}`);
    }

    return { content: [{ type: "text", text: lines.join("\n") }] };
  });

  // ─── romm_search_roms ────────────────────────────────────

  server.tool("romm_search_roms", "Search ROMs by name. Returns matching ROMs with basic info. Use this to find specific games.", {
    query: z.string().describe("Search term (game name)"),
    limit: z.number().optional().default(10).describe("Max results (default 10)"),
  }, { readOnlyHint: true }, async ({ query, limit }) => {
    const result = await client.browseRoms({
      search_term: query,
      limit: Math.min(limit, 50),
    });

    const items = result.items || result.data || result;
    const roms = Array.isArray(items) ? items : [];

    if (roms.length === 0) {
      return { content: [{ type: "text", text: `No ROMs found matching "${query}".` }] };
    }

    const lines = roms.map((r: any) =>
      `• [${r.id}] **${r.name || r.fs_name_no_tags}** (${r.platform_display_name || r.platform_slug})`
    );

    return {
      content: [{
        type: "text",
        text: [
          `🔍 **Search: "${query}"** (${roms.length} results)`,
          "",
          ...lines,
        ].join("\n"),
      }],
    };
  });

  // ─── romm_manage_collections ─────────────────────────────
  //  Mixed tool: list/get are readOnly, create/update are writes, delete is destructive.
  //  Host-level approval relies on destructiveHint; confirm_delete provides an additional
  //  application-level guard for irreversible operations.

  server.tool("romm_manage_collections", "Manage RomM collections. Actions: list, get, create, update, delete. Also supports smart and virtual collections.", {
    action: z.enum(["list", "get", "create", "update", "delete", "list_smart", "list_virtual"]).describe("Action to perform"),
    id: z.number().int().positive().optional().describe("Collection ID (for get/update/delete)"),
    name: z.string().trim().min(1).max(400).optional().describe("Collection name (for create/update)"),
    description: z.string().optional().describe("Collection description"),
    rom_ids: z.array(z.number().int().positive()).optional().describe("ROM IDs to add, not replace"),
    is_public: z.boolean().optional().describe("Make collection public"),
    is_favorite: z.boolean().optional().describe("Mark as favorites collection (create only)"),
    type: z.enum(["all", "genre", "franchise", "collection", "mode", "company", "publisher", "developer"]).optional().describe("Virtual collection type"),
    confirm_delete: z.boolean().optional().describe("Must be true for delete action"),
  }, { readOnlyHint: false, destructiveHint: true, idempotentHint: true }, async (params) => {
    const { action } = params;

    if (action === "list") {
      const cols = await client.listCollections();
      const lines = cols.map((c: any) =>
        `• [${c.id}] **${c.name}** — ${c.rom_count} ROMs ${c.description ? `(${c.description})` : ""}`
      );
      return { content: [{ type: "text", text: [`📁 **Collections** (${cols.length})`, "", ...lines].join("\n") }] };
    }

    if (action === "list_smart") {
      const cols = await client.listSmartCollections();
      const lines = cols.map((c: any) => `• [${c.id}] **${c.name}** — ${c.rom_count} ROMs`);
      return { content: [{ type: "text", text: [`🧠 **Smart Collections** (${cols.length})`, "", ...lines].join("\n") }] };
    }

    if (action === "list_virtual") {
      const cols = await client.listVirtualCollections(params.type);
      const lines = cols.map((c: any) => `• [${c.id}] **${c.name}** — ${c.rom_count} ROMs`);
      return { content: [{ type: "text", text: [`👻 **Virtual Collections** (${cols.length})`, "", ...lines].join("\n") }] };
    }

    if (action === "get") {
      if (!params.id) throw new Error("id required for get action");
      const col = await client.getCollection(params.id);
      const romLines = (col.rom_ids || []).slice(0, 20).map((rid: number) => `  ROM #${rid}`);
      return {
        content: [{
          type: "text",
          text: [
            `📁 **${col.name}**`,
            `ID: ${col.id}`,
            `Description: ${col.description || "N/A"}`,
            `ROMs: ${col.rom_count}`,
            ...(romLines.length > 0 ? ["", "ROM IDs:", ...romLines] : []),
            ...(col.rom_count > 20 ? [`  ... and ${col.rom_count - 20} more`] : []),
          ].join("\n"),
        }],
      };
    }

    if (action === "create") {
      requireWrite();
      if (!params.name) throw new Error("name required for create action");
      const col = await client.createCollection({
        name: params.name,
        description: params.description,
        rom_ids: params.rom_ids,
        is_public: params.is_public,
        is_favorite: params.is_favorite,
      });
      return { content: [{ type: "text", text: `✅ Created collection **${col.name}** (ID: ${col.id}) with ${col.rom_count} ROMs.` }] };
    }

    if (action === "update") {
      requireWrite();
      if (!params.id) throw new Error("id required for update action");
      if (params.is_favorite !== undefined) throw new Error("RomM only supports is_favorite when creating a collection.");
      const col = await client.updateCollection(params.id, params);
      return { content: [{ type: "text", text: `✅ Updated collection **${col.name}** (ID: ${col.id}).` }] };
    }

    if (action === "delete") {
      requireWrite();
      if (!params.id) throw new Error("id required for delete action");
      if (!params.confirm_delete) {
        return { content: [{ type: "text", text: `⚠️ To delete collection ${params.id}, set confirm_delete=true. This cannot be undone.` }] };
      }
      await client.deleteCollection(params.id);
      return { content: [{ type: "text", text: `🗑️ Deleted collection ID ${params.id}.` }] };
    }

    throw new Error(`Unknown action: ${action}`);
  });

  // ─── romm_get_collection_roms ────────────────────────────

  server.tool("romm_get_collection_roms", "Get all ROMs in a specific collection with details.", {
    id: z.number().describe("Collection ID"),
    limit: z.number().optional().default(50).describe("Max ROMs to return"),
    offset: z.number().optional().default(0).describe("Offset for pagination"),
  }, { readOnlyHint: true }, async ({ id, limit, offset }) => {
    const result = await client.browseRoms({ collection_id: id, limit, offset });
    const items = result.items || result.data || result;
    const roms = Array.isArray(items) ? items : [];
    const total = result.total || roms.length;

    const lines = roms.map((r: any) =>
      `• [${r.id}] **${r.name || r.fs_name_no_tags}** (${r.platform_display_name || r.platform_slug})`
    );

    return {
      content: [{
        type: "text",
        text: [
          `📁 **Collection ROMs** (${roms.length} of ${total})`,
          "",
          ...lines,
          ...(total > roms.length ? ["", `Use offset=${offset + roms.length} for more.`] : []),
        ].join("\n"),
      }],
    };
  });

  // ─── romm_list_firmware ──────────────────────────────────

  server.tool("romm_list_firmware", "List firmware files available in RomM, optionally filtered by platform.", {
    platform_id: z.number().optional().describe("Filter by platform ID"),
  }, { readOnlyHint: true }, async ({ platform_id }) => {
    const firmware = await client.listFirmware(platform_id);

    if (!Array.isArray(firmware) || firmware.length === 0) {
      return { content: [{ type: "text", text: "No firmware found." }] };
    }

    const lines = firmware.map((f: any) =>
      `• [${f.id}] **${f.name || f.filename}** (${f.platform_name || f.platform_slug || "?"})`
    );

    return {
      content: [{
        type: "text",
        text: [`💾 **Firmware** (${firmware.length})`, "", ...lines].join("\n"),
      }],
    };
  });

  // ─── romm_download_rom ───────────────────────────────────

  server.tool("romm_download_rom", "Get the download URL for a ROM file.", {
    id: z.number().describe("ROM ID"),
  }, { readOnlyHint: true }, async ({ id }) => {
    const rom = await client.getRom(id);
    const fileName = rom.fs_name || rom.name;
    const url = client.downloadRomUrl(id, fileName);

    return {
      content: [{
        type: "text",
        text: [
          `📥 **Download: ${rom.name || rom.fs_name_no_tags}**`,
          `Platform: ${rom.platform_display_name || rom.platform_slug}`,
          `Size: ${rom.fs_size_bytes ? `${(rom.fs_size_bytes / (1024 ** 2)).toFixed(1)} MB` : "N/A"}`,
          `URL: ${url}`,
          "",
          `Note: Requires authentication. Add header: Authorization: Bearer ***`
        ].join("\n"),
      }],
    };
  });

  // ─── romm_update_rom ─────────────────────────────────────

  server.tool("romm_update_rom", "Rename a ROM, add a note, or set its status in your favorites collection.", {
    id: z.number().int().positive().describe("ROM ID"),
    name: z.string().trim().min(1).optional().describe("New display name"),
    note_raw_markdown: z.string().trim().min(1).optional().describe("Markdown for a new private note; use romm_rom_notes to edit an existing one"),
    is_favorite: z.boolean().optional().describe("Add to or remove from your favorites collection"),
  }, { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, async ({ id, name, note_raw_markdown, is_favorite }) => {
    requireWrite();
    const done: string[] = [];
    try {
      if (name !== undefined) {
        const rom = await client.updateRomName(id, name);
        done.push(`Renamed to **${rom.name}**`);
      }
      if (note_raw_markdown !== undefined) {
        await client.addNote(id, { title: "Note", content: note_raw_markdown });
        done.push("Private note added");
      }
      if (is_favorite !== undefined) {
        await client.setRomFavorite(id, is_favorite);
        done.push(is_favorite ? "Added to favorites" : "Removed from favorites");
      }
    } catch (error) {
      if (!done.length) throw error;
      throw new Error(`ROM #${id}: ${done.join("; ")}. Remaining changes failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!done.length) throw new Error("Provide a name, note, or favorite status to update.");
    return { content: [{ type: "text", text: `ROM #${id}: ${done.join("; ")}.` }] };
  });

  // ─── romm_rom_notes ──────────────────────────────────────

  server.tool("romm_rom_notes", "Manage notes attached to a ROM. Actions: list, add, update, delete.", {
    action: z.enum(["list", "add", "update", "delete"]).describe("Action to perform"),
    rom_id: z.number().describe("ROM ID"),
    note_id: z.number().optional().describe("Note ID (for update/delete)"),
    title: z.string().optional().describe("Note title"),
    content: z.string().optional().describe("Note content (markdown)"),
    confirm_delete: z.boolean().optional().describe("Must be true for delete action"),
  }, { readOnlyHint: false, destructiveHint: true, idempotentHint: true }, async ({ action, rom_id, note_id, title, content, confirm_delete }) => {
    if (action === "list") {
      const notes = await client.listNotes(rom_id);
      if (!Array.isArray(notes) || notes.length === 0) {
        return { content: [{ type: "text", text: `No notes found for ROM ${rom_id}.` }] };
      }
      const lines = notes.map((n: any) => `• [${n.id}] **${n.title || "Untitled"}**\n  ${n.content || ""}`);
      return { content: [{ type: "text", text: [`📝 **Notes for ROM ${rom_id}**`, "", ...lines].join("\n") }] };
    }

    if (action === "add") {
      requireWrite();
      await client.addNote(rom_id, { title: title || "Note", content: content || "" });
      return { content: [{ type: "text", text: `✅ Added note to ROM ${rom_id}.` }] };
    }

    if (action === "update") {
      requireWrite();
      if (!note_id) throw new Error("note_id required for update");
      const updateData: Record<string, any> = {};
      if (title !== undefined) updateData.title = title;
      if (content !== undefined) updateData.content = content;
      await client.updateNote(rom_id, note_id, updateData);
      return { content: [{ type: "text", text: `✅ Updated note ${note_id} on ROM ${rom_id}.` }] };
    }

    if (action === "delete") {
      requireWrite();
      if (!note_id) throw new Error("note_id required for delete");
      if (!confirm_delete) {
        return { content: [{ type: "text", text: `⚠️ To delete note ${note_id} from ROM ${rom_id}, set confirm_delete=true. This cannot be undone.` }] };
      }
      await client.deleteNote(rom_id, note_id);
      return { content: [{ type: "text", text: `🗑️ Deleted note ${note_id} from ROM ${rom_id}.` }] };
    }

    throw new Error(`Unknown action: ${action}`);
  });

  // ─── romm_manage_saves ───────────────────────────────────

  server.tool("romm_manage_saves", "List save files, optionally filtered by ROM.", {
    rom_id: z.number().optional().describe("Filter by ROM ID"),
  }, { readOnlyHint: true }, async ({ rom_id }) => {
    const saves = await client.listSaves(rom_id);

    if (!Array.isArray(saves) || saves.length === 0) {
      return { content: [{ type: "text", text: "No saves found." }] };
    }

    const lines = saves.map((s: any) =>
      `• [${s.id}] ${s.file_name || s.filename || "Unknown"} — ROM #${s.rom_id} (${s.platform_slug || ""})`
    );

    return {
      content: [{
        type: "text",
        text: [`💾 **Save Files** (${saves.length})`, "", ...lines].join("\n"),
      }],
    };
  });

  // ─── romm_manage_states ──────────────────────────────────

  server.tool("romm_manage_states", "List save state files, optionally filtered by ROM.", {
    rom_id: z.number().optional().describe("Filter by ROM ID"),
  }, { readOnlyHint: true }, async ({ rom_id }) => {
    const states = await client.listStates(rom_id);

    if (!Array.isArray(states) || states.length === 0) {
      return { content: [{ type: "text", text: "No save states found." }] };
    }

    const lines = states.map((s: any) =>
      `• [${s.id}] ${s.file_name || s.filename || "Unknown"} — ROM #${s.rom_id} (${s.platform_slug || ""})`
    );

    return {
      content: [{
        type: "text",
        text: [`🎮 **Save States** (${states.length})`, "", ...lines].join("\n"),
      }],
    };
  });

  // ─── romm_screenshots ────────────────────────────────────

  server.tool("romm_screenshots", "List screenshots, optionally filtered by ROM.", {
    rom_id: z.number().optional().describe("Filter by ROM ID"),
  }, { readOnlyHint: true }, async ({ rom_id }) => {
    const screenshots = await client.listScreenshots(rom_id);

    if (!Array.isArray(screenshots) || screenshots.length === 0) {
      return { content: [{ type: "text", text: "No screenshots found." }] };
    }

    const lines = screenshots.map((s: any) =>
      `• [${s.id}] ROM #${s.rom_id} — ${s.file_name || s.filename || "Screenshot"}`
    );

    return {
      content: [{
        type: "text",
        text: `📸 Screenshots (${screenshots.length}):\n\n${lines.join("\n")}`,
      }],
    };
  });

  // ─── Activity and discovery ────────────────────────────────

  server.tool("romm_activity", "List currently active play sessions, optionally for one ROM. For past sessions use romm_play_history.", {
    rom_id: z.number().int().positive().optional().describe("Filter by ROM ID"),
  }, { readOnlyHint: true }, async ({ rom_id }) => {
    const activity = await client.getActivity(rom_id);
    const lines = activity.map((a) => `[${a.started_at}] ${a.username} — ${a.rom_name} (ROM #${a.rom_id})`);
    return { content: [{ type: "text", text: lines.length ? `Active play sessions (${lines.length}):\n${lines.join("\n")}` : "No active play sessions." }] };
  });

  server.tool("romm_play_history", "List recorded play sessions visible to the caller. Optionally filter by ROM or device.", {
    rom_id: z.number().int().positive().optional().describe("Filter by ROM ID"),
    device_id: z.string().trim().min(1).max(255).optional().describe("Device ID; required when the token cannot read across devices"),
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().nonnegative().default(0),
  }, { readOnlyHint: true }, async ({ rom_id, device_id, limit, offset }) => {
    const history = await client.getPlayHistory(rom_id, limit, offset, device_id);
    const lines = history.map((s) => `[${s.start_time}] ROM #${s.rom_id} — ${Math.round(s.duration_ms / 1000)} s`);
    if (lines.length === limit) lines.push(`Try offset=${offset + lines.length} for more.`);
    return { content: [{ type: "text", text: lines.length ? `Play history (offset ${offset}):\n${lines.join("\n")}` : "No recorded play sessions on this page." }] };
  });

  server.tool("romm_recommendations", "Recommend games from your library, or find similar games for a given ROM.", {
    rom_id: z.number().int().positive().optional().describe("Find similar games for this ROM"),
    limit: z.number().int().min(1).max(50).default(10),
  }, { readOnlyHint: true }, async ({ rom_id, limit }) => {
    const recommendations = await client.getRecommendations(rom_id, limit);
    const lines = recommendations.map(({ rom, reasons }) => {
      const why = reasons.map(({ facet, value }) => value ? `${facet}: ${value}` : facet).join(", ");
      return `• [${rom.id}] **${rom.name}** (${rom.platform_display_name})${why ? ` — ${why}` : ""}`;
    });
    return { content: [{ type: "text", text: lines.length ? lines.join("\n") : "No recommendations available." }] };
  });

  // ─── romm_system ─────────────────────────────────────────

  //  Mixed tool: heartbeat/config are read-only; scan/metadata_scan trigger heavy
  //  background operations, so the tool is not marked as readOnly.

  server.tool("romm_system", "Check health or config, queue a library or metadata scan, or check scan status.", {
    action: z.enum(["heartbeat", "config", "scan", "metadata_scan", "scan_status"]),
    confirm_scan: z.boolean().optional().describe("Must be true before queuing either scan"),
    task_id: z.string().min(1).max(255).regex(/^[A-Za-z0-9_:-]+$/).optional().describe("Task ID returned when queuing a scan"),
  }, { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, async ({ action, confirm_scan, task_id }) => {
    if (action === "heartbeat") {
      const hb = await client.heartbeat();
      const version = hb.SYSTEM?.VERSION || "unknown";
      const showWizard = hb.SYSTEM?.SHOW_SETUP_WIZARD ? "YES" : "no";
      return {
        content: [{
          type: "text",
          text: [
            `💓 **RomM Heartbeat**`,
            `Version: ${version}`,
            `Setup Wizard: ${showWizard}`,
          ].join("\n"),
        }],
      };
    }

    if (action === "config") {
      const config = await client.getConfig();
      const keys = Object.keys(config).slice(0, 20).join(", ");
      return {
        content: [{
          type: "text",
          text: [
            `⚙️ **RomM Config**`,
            `File mounted: ${config.CONFIG_FILE_MOUNTED}`,
            `File writable: ${config.CONFIG_FILE_WRITABLE}`,
            `Parse error: ${config.CONFIG_FILE_PARSE_ERROR || "none"}`,
            "",
            `Config keys (${Object.keys(config).length} total):`,
            `${keys}...`,
          ].join("\n"),
        }],
      };
    }

    if (action === "scan_status") {
      if (!task_id) throw new Error("task_id is required to check scan status.");
      const task = await client.getTaskStatus(task_id);
      return { content: [{ type: "text", text: `${task.task_name} (${task.task_id}): ${task.status}` }] };
    }

    if (action === "scan" || action === "metadata_scan") {
      requireWrite();
      if (!confirm_scan) {
        return { content: [{ type: "text", text: "A library-wide scan can be resource-intensive. To queue it, set confirm_scan=true." }] };
      }
      const task = await client.queueScan(action === "scan" ? "quick" : "update");
      return { content: [{ type: "text", text: `Scan queued (task_id: ${task.task_id}, status: ${task.status}). Use scan_status to follow it.` }] };
    }

    throw new Error(`Unknown action: ${action}`);
  });

  return server;
}