<script lang="ts">
    import { X, HelpCircle } from "lucide-svelte";
    import { createEventDispatcher } from "svelte";
    import { t } from "$lib/i18n";

    export let show = false;

    const dispatch = createEventDispatcher();
    const siteUrl = typeof location !== "undefined" ? location.origin : "https://nowplayingat.suibari.com";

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

            <h2 class="text-xl font-semibold text-white mb-4 flex items-center gap-2 flex-shrink-0">
                <HelpCircle size={20} strokeWidth={1.5} class="text-gray-400" />
                {$t('setup.modal.title')}
            </h2>

            <div class="space-y-6 text-sm text-gray-300 leading-relaxed overflow-y-auto pr-2 custom-scrollbar">
                <p class="text-gray-400">{$t('setup.modal.intro')}</p>

                <section>
                    <h3 class="font-semibold text-white mb-1">{$t('setup.modal.a.title')}</h3>
                    <p>{$t('setup.modal.a.desc')}</p>
                    <ol class="list-decimal pl-5 mt-3 space-y-1.5 text-gray-300">
                        <li>{$t('setup.modal.a.step1')}</li>
                        <li>
                            {$t('setup.modal.a.step2')}
                            <code class="block mt-1 text-xs text-gray-400 break-all">{siteUrl}/1/submit-listens</code>
                            <code class="block text-xs text-gray-400 break-all">{siteUrl}</code>
                        </li>
                        <li>{$t('setup.modal.a.step3')}</li>
                    </ol>
                </section>

                <hr class="border-gray-800" />

                <section>
                    <h3 class="font-semibold text-white mb-1">{$t('setup.modal.b.title')}</h3>
                    <p>{$t('setup.modal.b.desc')}</p>
                </section>

                <p class="text-xs text-gray-500">{$t('setup.modal.note')}</p>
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
