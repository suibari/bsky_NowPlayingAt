<script lang="ts">
  import { Loader2, CircleCheck } from "lucide-svelte";
  import { t, locale } from "$lib/i18n";
  import { tokenReceived, tokenWaiting } from "$lib/scrobbleToken";

  $: fmt = (iso: string) =>
    new Date(iso).toLocaleString($locale === "ja" ? "ja-JP" : "en-US", { dateStyle: "medium", timeStyle: "short" });
</script>

{#if $tokenReceived}
  <div class="flex items-start gap-2 rounded-lg border border-gray-700 bg-gray-800/60 px-3 py-2.5" aria-live="polite">
    <CircleCheck size={16} strokeWidth={1.5} class="text-green-400 shrink-0 mt-0.5" />
    <p class="text-sm text-gray-300 min-w-0">
      <span class="text-white">{$t("settings.token.received")}</span>
      <span class="block truncate">{$tokenReceived.track} / {$tokenReceived.artist}</span>
      <span class="block text-xs text-gray-500">{fmt($tokenReceived.playedAt)} · {$tokenReceived.client}</span>
    </p>
  </div>
{:else if $tokenWaiting}
  <div class="flex items-start gap-2 rounded-lg border border-dashed border-gray-700 px-3 py-2.5" aria-live="polite">
    <Loader2 size={16} strokeWidth={1.5} class="text-gray-400 shrink-0 mt-0.5 animate-spin" />
    <p class="text-sm text-gray-400">
      <span class="text-gray-200">{$t("settings.token.waiting")}</span>
      <span class="block text-xs text-gray-500 mt-0.5">{$t("settings.token.waitingHint")}</span>
    </p>
  </div>
{/if}
