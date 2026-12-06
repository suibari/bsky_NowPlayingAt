<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { KeyRound, Copy, Check, Loader2, CircleCheck } from "lucide-svelte";
  import { t, locale } from "$lib/i18n";

  type ReceivedPlay = { track: string; artist: string; playedAt: string; client: string };
  type Status = { issued: boolean; createdAt?: string; lastUsedAt?: string | null; lastPlay?: ReceivedPlay | null };

  // A play counts as "since this token" when it was played after the token was
  // issued (with slack: scrobblers send the start time of a song already playing).
  const SINCE_SLACK_MS = 15 * 60_000;
  const POLL_MS = 10_000;
  let poll: ReturnType<typeof setInterval> | null = null;

  $: received = status?.issued && status.lastPlay && status.createdAt
    && Date.parse(status.lastPlay.playedAt) >= Date.parse(status.createdAt) - SINCE_SLACK_MS
    ? status.lastPlay : null;
  $: waiting = !!status?.issued && !received;
  $: setPolling(waiting);

  function setPolling(on: boolean) {
    if (typeof window === "undefined") return;
    if (on && !poll) {
      poll = setInterval(() => { if (document.visibilityState === "visible" && !busy) refresh(); }, POLL_MS);
    } else if (!on && poll) {
      clearInterval(poll);
      poll = null;
    }
  }

  async function refresh() {
    try {
      const res = await fetch("/api/scrobble-token");
      if (res.ok) status = await res.json();
    } catch {
      // keep the last status; the next poll retries
    }
  }

  onDestroy(() => setPolling(false));

  let status: Status | null = null;
  let freshToken = ""; // shown once, right after issuing
  let busy = false;
  let errorMsg = "";
  let copied = "";

  const submitUrl = typeof location !== "undefined" ? `${location.origin}/1/submit-listens` : "";
  const baseUrl = typeof location !== "undefined" ? location.origin : "";

  function fmt(iso: string | null | undefined): string {
    if (!iso) return "";
    return new Date(iso).toLocaleString(get(locale) === "ja" ? "ja-JP" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  async function call(method: "GET" | "POST" | "DELETE") {
    busy = true;
    errorMsg = "";
    try {
      const res = await fetch("/api/scrobble-token", { method });
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      if (body.token) freshToken = body.token;
      if (method === "DELETE") freshToken = "";
      status = body;
    } catch {
      errorMsg = get(t)("settings.token.error");
    } finally {
      busy = false;
    }
  }

  function issue() {
    if (status?.issued && !confirm(get(t)("settings.token.reissueConfirm"))) return;
    call("POST");
  }

  function revoke() {
    if (!confirm(get(t)("settings.token.revokeConfirm"))) return;
    call("DELETE");
  }

  async function copy(text: string, which: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = which;
      setTimeout(() => (copied = ""), 1500);
    } catch {
      // clipboard blocked; the value is selectable anyway
    }
  }

  onMount(() => call("GET"));
</script>

<div class="bg-gray-900 border border-gray-800 rounded-xl p-6">
  <div class="flex items-center gap-3 mb-4">
    <KeyRound size={18} strokeWidth={1.5} class="text-gray-400" />
    <h2 class="text-xl font-semibold text-white">{$t("settings.token.title")}</h2>
  </div>
  <p class="text-gray-400 text-sm mb-5">{$t("settings.token.desc")}</p>

  <div class="mb-5 space-y-3">
    {#each [
      { key: "full", url: submitUrl, label: $t("settings.token.urlFull"), hint: $t("settings.token.urlFullHint") },
      { key: "base", url: baseUrl, label: $t("settings.token.urlBase"), hint: $t("settings.token.urlBaseHint") },
    ] as row (row.key)}
      <div>
        <span class="block text-sm text-gray-400 mb-1">{row.label}</span>
        <div class="flex gap-2">
          <code class="flex-1 min-w-0 truncate bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-gray-200 select-all">{row.url}</code>
          <button
            on:click={() => copy(row.url, row.key)}
            class="shrink-0 flex items-center gap-1 px-3 rounded-lg border border-gray-700 text-sm text-gray-300 hover:border-green-500 hover:text-white transition-colors"
          >
            {#if copied === row.key}<Check size={14} />{:else}<Copy size={14} />{/if}
            {copied === row.key ? $t("settings.token.copied") : $t("settings.token.copy")}
          </button>
        </div>
        <p class="text-xs text-gray-500 mt-1">{row.hint}</p>
      </div>
    {/each}
  </div>

  {#if freshToken}
    <div class="mb-4 rounded-lg border border-green-700 bg-green-950/40 p-4">
      <p class="text-sm text-green-300 mb-2">{$t("settings.token.showOnce")}</p>
      <div class="flex gap-2">
        <code class="flex-1 min-w-0 break-all bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white select-all">{freshToken}</code>
        <button
          on:click={() => copy(freshToken, "token")}
          class="shrink-0 flex items-center gap-1 px-3 rounded-lg bg-green-600 hover:bg-green-500 text-sm font-semibold text-white transition-colors"
        >
          {#if copied === "token"}<Check size={14} />{:else}<Copy size={14} />{/if}
          {copied === "token" ? $t("settings.token.copied") : $t("settings.token.copy")}
        </button>
      </div>
    </div>
  {/if}

  {#if status}
    {#if status.issued}
      <p class="text-sm text-gray-300">
        {$t("settings.token.issued", { created: fmt(status.createdAt) })}
        <span class="text-gray-500">·</span>
        {status.lastUsedAt ? $t("settings.token.lastUsed", { used: fmt(status.lastUsedAt) }) : $t("settings.token.neverUsed")}
      </p>
      {#if !freshToken}
        <code class="mt-2 block bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-gray-500">npat_••••••••••••••••••••••••</code>
      {/if}
      {#if received}
        <div class="mt-4 flex items-start gap-2 rounded-lg border border-gray-700 bg-gray-800/60 px-3 py-2.5" aria-live="polite">
          <CircleCheck size={16} strokeWidth={1.5} class="text-green-400 shrink-0 mt-0.5" />
          <p class="text-sm text-gray-300 min-w-0">
            <span class="text-white">{$t("settings.token.received")}</span>
            <span class="block truncate">{received.track} / {received.artist}</span>
            <span class="block text-xs text-gray-500">{fmt(received.playedAt)} · {received.client}</span>
          </p>
        </div>
      {:else if waiting}
        <div class="mt-4 flex items-start gap-2 rounded-lg border border-dashed border-gray-700 px-3 py-2.5" aria-live="polite">
          <Loader2 size={16} strokeWidth={1.5} class="text-gray-400 shrink-0 mt-0.5 animate-spin" />
          <p class="text-sm text-gray-400">
            <span class="text-gray-200">{$t("settings.token.waiting")}</span>
            <span class="block text-xs text-gray-500 mt-0.5">{$t("settings.token.waitingHint")}</span>
          </p>
        </div>
      {/if}
      <div class="mt-4 flex gap-2">
        <button
          on:click={issue}
          disabled={busy}
          class="flex-1 bg-gray-800 hover:bg-gray-700 border border-gray-700 disabled:opacity-50 text-white font-semibold py-2.5 rounded-lg transition-colors"
        >
          {$t("settings.token.reissue")}
        </button>
        <button
          on:click={revoke}
          disabled={busy}
          class="flex-1 bg-red-900/20 hover:bg-red-900/40 border border-red-900/50 disabled:opacity-50 text-red-400 font-semibold py-2.5 rounded-lg transition-colors"
        >
          {$t("settings.token.revoke")}
        </button>
      </div>
    {:else}
      <p class="text-sm text-gray-500 mb-4">{$t("settings.token.none")}</p>
      <button
        on:click={issue}
        disabled={busy}
        class="w-full bg-green-600 hover:bg-green-500 disabled:bg-gray-700 disabled:text-gray-500 text-white font-semibold py-3 rounded-lg transition-colors"
      >
        {$t("settings.token.issue")}
      </button>
    {/if}
  {/if}

  {#if errorMsg}
    <p class="text-red-400 text-sm mt-3">{errorMsg}</p>
  {/if}
</div>
