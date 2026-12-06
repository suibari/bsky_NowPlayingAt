<script lang="ts">
  import { Copy, Check } from "lucide-svelte";
  import { t } from "$lib/i18n";

  export let value: string;

  let copied = false;

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // clipboard blocked; the value is selectable anyway
    }
  }
</script>

<div class="flex gap-2 mt-1.5">
  <code class="flex-1 min-w-0 truncate bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-xs text-gray-200 select-all">{value}</code>
  <button
    on:click={copy}
    class="shrink-0 flex items-center gap-1 px-2.5 rounded-lg border border-gray-700 text-xs text-gray-300 hover:border-green-500 hover:text-white transition-colors"
  >
    {#if copied}<Check size={12} />{:else}<Copy size={12} />{/if}
    {copied ? $t("settings.token.copied") : $t("settings.token.copy")}
  </button>
</div>
