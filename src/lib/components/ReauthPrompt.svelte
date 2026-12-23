<script lang="ts">
  import { Loader2 } from "lucide-svelte";
  import { signIn, signOut } from "$lib/atproto";
  import { t } from "$lib/i18n";

  export let handle: string;

  let copy = true;
  let busy = false;
  let failed = false;

  async function reauth() {
    busy = true;
    failed = false;
    try {
      await signIn(handle, { copy });
    } catch (e) {
      console.error(e);
      failed = true;
      busy = false;
    }
  }

  async function logout() {
    try {
      await signOut();
    } catch {
      alert($t("settings.error.network"));
      return;
    }
    location.href = "/";
  }
</script>

<div
  class="fixed inset-0 z-[60] bg-gray-950/95 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
  role="dialog"
  aria-modal="true"
  aria-labelledby="reauth-title"
>
  <div class="w-full max-w-md bg-gray-900 border border-gray-800 rounded-2xl p-6 sm:p-8">
    <h2 id="reauth-title" class="text-xl font-semibold text-white mb-3">{$t("reauth.title")}</h2>
    <p class="text-sm text-gray-300 leading-relaxed mb-5">{$t("reauth.desc")}</p>

    <div class="rounded-xl border border-gray-800 bg-gray-950/60 p-4 mb-6">
      <p class="text-sm font-semibold text-white mb-1">{$t("reauth.copy.title")}</p>
      <p class="text-sm text-gray-400 leading-relaxed mb-3">{$t("reauth.copy.desc")}</p>
      <label class="flex items-start gap-2 text-sm text-gray-300 cursor-pointer">
        <input type="checkbox" bind:checked={copy} class="mt-0.5 accent-green-500" />
        <span>{$t("reauth.copy.check")}</span>
      </label>
    </div>

    <button
      on:click={reauth}
      disabled={busy}
      class="w-full bg-green-500 hover:bg-green-400 text-black font-semibold py-3 rounded-xl transition flex items-center justify-center gap-2 disabled:opacity-70"
    >
      {#if busy}
        <Loader2 class="animate-spin" size={18} /> {$t("redirect")}
      {:else}
        {$t("reauth.btn")}
      {/if}
    </button>
    {#if failed}
      <p class="text-sm text-red-400 mt-3">{$t("reauth.error")}</p>
    {/if}
    <p class="text-xs text-gray-500 mt-4 leading-relaxed">{$t("reauth.note")}</p>
    <button on:click={logout} class="mt-4 text-sm text-gray-400 hover:text-white transition">
      {$t("reauth.signout")}
    </button>
  </div>
</div>
