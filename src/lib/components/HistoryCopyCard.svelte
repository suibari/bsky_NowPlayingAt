<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { History } from "lucide-svelte";
  import { t } from "$lib/i18n";

  type Status = "none" | "pending" | "running" | "done" | "declined" | "failed";
  type View = { status: Status; copied: number; total: number | null; lastError: string | null };

  let view: View | null = null;
  let busy = false;
  let errorMsg = "";
  let timer: ReturnType<typeof setInterval> | null = null;

  $: active = view?.status === "pending" || view?.status === "running";
  $: pct = view?.total ? Math.min(100, Math.round((view.copied / view.total) * 100)) : 0;

  async function call(action?: "decline" | "resume") {
    busy = !!action;
    errorMsg = "";
    try {
      const res = await fetch("/api/migration", action
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }
        : undefined);
      if (!res.ok) throw new Error(String(res.status));
      view = await res.json();
    } catch {
      if (action) errorMsg = get(t)("settings.copy.error");
    } finally {
      busy = false;
    }
  }

  function decline() {
    if (!confirm(get(t)("settings.copy.declineConfirm"))) return;
    call("decline");
  }

  onMount(() => {
    call();
    // Progress moves a batch every ~12 minutes; a slow poll is enough.
    timer = setInterval(() => { if (active && document.visibilityState === "visible") call(); }, 60_000);
  });
  onDestroy(() => { if (timer) clearInterval(timer); });
</script>

<div class="bg-gray-900 border border-gray-800 rounded-xl p-6">
  <div class="flex items-center gap-3 mb-4">
    <History size={18} strokeWidth={1.5} class="text-gray-400" />
    <h2 class="text-xl font-semibold text-white">{$t("settings.copy.title")}</h2>
  </div>
  <p class="text-gray-400 text-sm mb-5">{$t("settings.copy.desc")}</p>

  {#if view}
    <div class="flex items-baseline justify-between gap-4 mb-2">
      <span class="text-sm font-semibold text-white">{$t(`settings.copy.status.${view.status}`)}</span>
      {#if view.total != null}
        <span class="text-sm text-gray-400 tabular-nums">{view.copied.toLocaleString()} / {view.total.toLocaleString()}</span>
      {:else if view.copied > 0}
        <!-- The total is known only when the copy finishes (rows started before that show copied / total). -->
        <span class="text-sm text-gray-400 tabular-nums">{$t("settings.copy.copiedSoFar", { count: view.copied.toLocaleString() })}</span>
      {/if}
    </div>
    {#if view.total}
      <div class="h-1.5 rounded-full bg-gray-800 overflow-hidden mb-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div class="h-full rounded-full {view.status === 'done' ? 'bg-green-500' : 'bg-gray-400'}" style="width: {pct}%"></div>
      </div>
    {/if}
    <p class="text-xs text-gray-500">{$t(`settings.copy.hint.${view.status}`)}</p>
    {#if view.status === "failed" && view.lastError}
      <p class="text-xs text-gray-500 mt-1">{$t("settings.copy.reason", { reason: view.lastError })}</p>
    {/if}

    {#if active}
      <button
        on:click={decline}
        disabled={busy}
        class="mt-4 w-full bg-gray-800 hover:bg-gray-700 border border-gray-700 disabled:opacity-50 text-white font-semibold py-2.5 rounded-lg transition-colors"
      >{$t("settings.copy.decline")}</button>
    {:else if view.status === "declined" || view.status === "failed" || view.status === "none"}
      <button
        on:click={() => call("resume")}
        disabled={busy}
        class="mt-4 w-full bg-gray-800 hover:bg-gray-700 border border-gray-700 disabled:opacity-50 text-white font-semibold py-2.5 rounded-lg transition-colors"
      >{view.status === "none" ? $t("settings.copy.start") : $t("settings.copy.resume")}</button>
    {/if}
    {#if errorMsg}<p class="text-sm text-red-400 mt-3">{errorMsg}</p>{/if}
  {/if}
</div>
