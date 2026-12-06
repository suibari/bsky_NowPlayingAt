<script lang="ts">
  import { t } from "$lib/i18n";
  import { scrobbleToken } from "$lib/scrobbleToken";
  import CopyField from "./CopyField.svelte";

  // Compact issue / show-once / re-issue control for the setup guide.
</script>

{#if $scrobbleToken.status}
  {#if $scrobbleToken.freshToken}
    <CopyField value={$scrobbleToken.freshToken} />
    <p class="text-xs text-green-300 mt-1.5">{$t("settings.token.showOnce")}</p>
  {:else if $scrobbleToken.status.issued}
    <code class="mt-1.5 block bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-xs text-gray-500">npat_••••••••••••••••••••••••</code>
    <p class="text-xs text-gray-500 mt-1.5">
      {$t("setup.modal.token.issued")}
      <button on:click={scrobbleToken.issue} disabled={$scrobbleToken.busy} class="text-green-400 hover:underline disabled:opacity-50">{$t("settings.token.reissue")}</button>
    </p>
  {:else}
    <button
      on:click={scrobbleToken.issue}
      disabled={$scrobbleToken.busy}
      class="mt-1.5 bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors"
    >{$t("settings.token.issue")}</button>
  {/if}
  {#if $scrobbleToken.error}<p class="text-xs text-red-400 mt-1.5">{$scrobbleToken.error}</p>{/if}
{/if}
