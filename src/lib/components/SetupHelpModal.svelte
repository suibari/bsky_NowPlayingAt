<script lang="ts">
    import { X, HelpCircle } from "lucide-svelte";
    import { createEventDispatcher } from "svelte";
    import { t } from "$lib/i18n";
    import CopyField from "./CopyField.svelte";
    import TokenIssue from "./TokenIssue.svelte";
    import TokenReceiveStatus from "./TokenReceiveStatus.svelte";

    export let show = false;

    const dispatch = createEventDispatcher();
    const siteUrl = typeof location !== "undefined" ? location.origin : "https://nowplayingat.suibari.com";
    const submitUrl = `${siteUrl}/1/submit-listens`;

    type Tab = "webscrobbler" | "other" | "teal";
    const tabs: Tab[] = ["webscrobbler", "other", "teal"];
    let tab: Tab = "webscrobbler";

    function close() {
        dispatch("close");
        show = false;
    }
</script>

{#if show}
    <div
        class="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        on:click|self={close}
        role="button"
        tabindex="0"
        on:keydown={(e) => e.key === "Escape" && close()}
    >
        <div
            class="bg-gray-900 border border-gray-700 rounded-xl p-6 w-full max-w-md shadow-2xl relative max-h-[85vh] flex flex-col"
        >
            <button
                on:click={close}
                class="absolute top-4 right-4 text-gray-400 hover:text-white z-10"
                aria-label={$t('setup.modal.btn.close')}
            >
                <X size={24} />
            </button>

            <h2 class="text-xl font-semibold text-white mb-2 flex items-center gap-2 flex-shrink-0">
                <HelpCircle size={20} strokeWidth={1.5} class="text-gray-400" />
                {$t('setup.modal.title')}
            </h2>
            <p class="text-sm text-gray-400 mb-4 flex-shrink-0">{$t('setup.modal.intro')}</p>

            <div class="flex gap-1 p-1 rounded-lg bg-gray-950/60 border border-gray-800 mb-4 flex-shrink-0" role="tablist">
                {#each tabs as k}
                    <button
                        role="tab"
                        aria-selected={tab === k}
                        on:click={() => (tab = k)}
                        class="flex-1 px-2 py-1.5 rounded-md text-xs font-semibold transition-colors {tab === k ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-white'}"
                    >
                        {$t(`setup.modal.tab.${k}`)}
                        {#if k === "webscrobbler"}<span class="block text-[11px] font-normal text-green-400">{$t('setup.modal.recommended')}</span>{/if}
                    </button>
                {/each}
            </div>

            <div class="text-sm text-gray-300 leading-relaxed overflow-y-auto pr-2 custom-scrollbar" role="tabpanel">
                {#if tab === "webscrobbler"}
                    <p class="text-gray-400 mb-1">{$t('setup.modal.ws.desc')}</p>
                    <p class="text-gray-400 mb-3">{$t('setup.modal.ws.why')}</p>
                    <ol class="list-decimal pl-5 space-y-3">
                        <li>
                            {$t('setup.modal.ws.step1')}
                            <a href="https://web-scrobbler.com/" target="_blank" rel="noopener noreferrer" class="text-green-400 hover:underline">{$t('setup.modal.ws.step1.link')}</a>
                        </li>
                        <li>
                            {$t('setup.modal.ws.step2')}
                            <TokenIssue />
                        </li>
                        <li>
                            {$t('setup.modal.ws.step3')}
                            <CopyField value={submitUrl} />
                        </li>
                        <li>{$t('setup.modal.ws.step4')}</li>
                        <li>
                            {$t('setup.modal.ws.step5')}
                            <div class="mt-2"><TokenReceiveStatus /></div>
                        </li>
                    </ol>
                {:else if tab === "other"}
                    <p class="text-gray-400 mb-3">{$t('setup.modal.other.desc')}</p>
                    <ol class="list-decimal pl-5 space-y-3">
                        <li>
                            {$t('setup.modal.other.step1')}
                            <TokenIssue />
                        </li>
                        <li>
                            {$t('setup.modal.other.step2')}
                            <CopyField value={siteUrl} />
                            <span class="block text-xs text-gray-500 mt-1.5">{$t('setup.modal.other.step2.full')}</span>
                            <CopyField value={submitUrl} />
                        </li>
                        <li>
                            {$t('setup.modal.other.step3')}
                            <div class="mt-2"><TokenReceiveStatus /></div>
                        </li>
                    </ol>
                {:else}
                    <h3 class="font-semibold text-white mb-1">{$t('setup.modal.teal.what.title')}</h3>
                    <p class="text-gray-400">{$t('setup.modal.teal.what')}</p>
                    <p class="text-gray-400 mt-2">{$t('setup.modal.teal.trackers')}</p>
                    <a href="https://teal.fm/start" target="_blank" rel="noopener noreferrer" class="inline-block mt-2 text-green-400 hover:underline">{$t('setup.modal.teal.link')}</a>
                    <h3 class="font-semibold text-white mt-5 mb-1">{$t('setup.modal.teal.npat.title')}</h3>
                    <p>{$t('setup.modal.teal.desc')}</p>
                    <p class="text-gray-400 mt-2">{$t('setup.modal.teal.note')}</p>
                {/if}

                <p class="text-xs text-gray-500 mt-5">{$t('setup.modal.note')}</p>
            </div>

            <button
                on:click={close}
                class="w-full mt-6 bg-gray-700 hover:bg-gray-600 text-white font-semibold py-2 rounded-lg transition-colors flex-shrink-0"
            >
                {$t('setup.modal.btn.close')}
            </button>
        </div>
    </div>
{/if}
