<script lang="ts">
  import { userProfile, authState, agent, mutedDidsStore } from "$lib/stores";
  import { signOut } from "$lib/atproto";
  import { LogOut, Music, Loader2, Globe, HelpCircle, Radio } from "lucide-svelte";
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import { t } from "$lib/i18n";
  import LangToggle from "$lib/components/LangToggle.svelte";
  import SetupHelpModal from "$lib/components/SetupHelpModal.svelte";
  import ScrobbleTokenCard from "$lib/components/ScrobbleTokenCard.svelte";
  import HistoryCopyCard from "$lib/components/HistoryCopyCard.svelte";

  let autoEnabled = false;
  let attachImage = true;
  let customText = "";
  let postProbability = 100;
  // null until it is known; the switch stays disabled, so an unknown value is never saved.
  let hideFromFeed: boolean | null = null;
  let savedHideFromFeed: boolean | null = null;
  let loaded = false;
  let saving = false;
  let saved = false;
  let saveError = "";
  let showSetupModal = false;

  onMount(async () => {
    // Load the saved auto-post settings
    try {
      const res = await fetch("/api/register");
      if (res.ok) {
        const data = await res.json();
        autoEnabled = data.enabled ?? false;
        attachImage = data.attach_image ?? true;
        customText = data.custom_text ?? "";
        postProbability = data.post_probability ?? 100;
        hideFromFeed = savedHideFromFeed = data.hide_from_feed ?? null;
      }
    } catch {
      // not registered yet
    } finally {
      loaded = true;
    }
  });

  async function handleSignOut() {
    if (!confirm(get(t)('settings.signout.confirm'))) return;
    try {
      await signOut();
    } catch {
      alert(get(t)('settings.error.network'));
      return;
    }

    authState.set({ isLoading: false, error: null, isAuthenticated: false });
    userProfile.set(null);
    agent.set(null);
    mutedDidsStore.reset();

    goto("/");
  }

  async function saveSettings() {
    saving = true;
    saved = false;
    saveError = "";

    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: autoEnabled,
          attach_image: attachImage,
          custom_text: customText.trim() || null,
          post_probability: postProbability,
          // Written to the user's PDS, so only when it changed.
          hide_from_feed: hideFromFeed === savedHideFromFeed ? undefined : hideFromFeed,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        saveError = err.error === 'DB_SAVE_FAILED'
          ? get(t)('settings.error.DB_SAVE_FAILED')
          : err.error === 'PDS_SAVE_FAILED'
            ? get(t)('settings.error.PDS_SAVE_FAILED')
            : get(t)('settings.error.save');
      } else {
        savedHideFromFeed = hideFromFeed;
        saved = true;
      }
    } catch {
      saveError = get(t)('settings.error.network');
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head>
  <title>設定 | なうぷれあっと</title>
  <meta name="robots" content="noindex,follow" />
</svelte:head>

<div class="min-h-screen p-6 max-w-4xl mx-auto">
  <div class="topbar-layout">
    <a
      href="/"
      class="flex flex-col items-center hover:opacity-80 transition-opacity group"
    >
      <div class="inline-block text-3xl font-black tracking-tighter leading-none group-hover:underline decoration-green-500 underline-offset-4">
        <span class="text-white">なうぷれ</span><span class="text-green-500">あっと</span>
      </div>
      <div class="text-[10px] text-gray-400 font-bold tracking-widest mt-1 uppercase">#NowPlaying on ATprotocol</div>
    </a>
  </div>

  <h1 class="text-3xl font-semibold text-white mb-8">{$t('settings.title')}</h1>

  {#if $authState.isLoading}
    <div class="flex items-center justify-center h-64">
      <Loader2 class="w-8 h-8 animate-spin text-green-500" />
    </div>
  {:else if $userProfile}
    <!-- Profile header -->
    <div class="flex items-center gap-4 mb-8">
      {#if $userProfile.avatar}
        <img
          src={$userProfile.avatar}
          alt="avatar"
          class="w-14 h-14 rounded-full border-2 border-gray-700"
        />
      {/if}
      <div>
        <h2 class="text-lg font-semibold text-white">
          {$userProfile.displayName || $userProfile.handle}
        </h2>
        <p class="text-gray-400 text-sm">@{$userProfile.handle}</p>
      </div>
    </div>

    <div class="space-y-4">
      <!-- 1. Auto Now Playing -->
      <div class="bg-gray-900 border border-gray-800 rounded-xl p-6">
        <div class="flex items-center gap-3 mb-4">
          <Music size={18} strokeWidth={1.5} class="text-gray-400" />
          <h2 class="text-xl font-semibold text-white">{$t('settings.autopost.title')}</h2>
          <button
            on:click={() => (showSetupModal = true)}
            class="ml-auto flex items-center gap-1 text-xs text-green-400 hover:text-green-300 hover:underline"
          >
            <HelpCircle size={14} />
            {$t('setup.help.btn')}
          </button>
        </div>
        <p class="text-gray-400 text-sm mb-6">
          {$t('settings.autopost.desc1')}<br />
          {$t('settings.autopost.desc2')}
        </p>

        <div class="space-y-4">
          <div class="border-l-2 border-gray-700 pl-4 space-y-4 transition-opacity {autoEnabled ? 'opacity-100' : 'opacity-40'} {autoEnabled ? '' : 'pointer-events-none'}">
            <div>
              <label class="block text-sm text-gray-400 mb-1" for="customText">{$t('settings.customtext.label')}</label>
              <input
                id="customText"
                type="text"
                bind:value={customText}
                placeholder={$t('settings.customtext.placeholder')}
                maxlength="100"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-2 text-white placeholder-gray-600 focus:outline-none focus:border-green-500 transition-colors"
              />
              <p class="text-xs text-gray-600 mt-1">{$t('settings.customtext.hint')}</p>
            </div>

            <div class="flex items-center justify-between">
              <span class="text-sm text-gray-400">{$t('settings.attachimage.toggle')}</span>
              <button
                on:click={() => (attachImage = !attachImage)}
                class="relative inline-flex h-6 w-11 items-center rounded-full transition-colors {attachImage ? 'bg-green-500' : 'bg-gray-600'}"
              >
                <span
                  class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform {attachImage ? 'translate-x-6' : 'translate-x-1'}"
                ></span>
              </button>
            </div>

            <div>
              <div class="flex items-center justify-between mb-1">
                <label class="text-sm text-gray-400" for="postProbability">
                  {$t('settings.probability.label')}
                </label>
                <span class="text-sm font-semibold text-green-400">
                  {$t('settings.probability.value', { value: String(postProbability) })}
                </span>
              </div>
              <input
                id="postProbability"
                type="range"
                min="0"
                max="100"
                step="1"
                bind:value={postProbability}
                class="w-full h-2 rounded-lg appearance-none cursor-pointer bg-gray-700 accent-green-500"
              />
              <p class="text-xs text-gray-600 mt-1">{$t('settings.probability.hint')}</p>
            </div>
          </div>

          <div class="flex items-center justify-between gap-4">
            <div>
              <span class="text-sm text-gray-400">{$t('settings.autopost.toggle')}</span>
              <p class="text-xs text-gray-600 mt-0.5">{$t('settings.autopost.toggle.hint')}</p>
            </div>
            <button
              on:click={() => (autoEnabled = !autoEnabled)}
              class="relative inline-flex h-6 w-11 items-center rounded-full transition-colors {autoEnabled ? 'bg-green-500' : 'bg-gray-600'}"
            >
              <span
                class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform {autoEnabled ? 'translate-x-6' : 'translate-x-1'}"
              ></span>
            </button>
          </div>
        </div>

        <!-- Privacy subsection -->
        <div class="border-t border-gray-800 mt-6 pt-6">
          <div class="flex items-center gap-3 mb-2">
            <Radio size={18} strokeWidth={1.5} class="text-gray-400" />
            <h3 class="text-xl font-semibold text-white">{$t('settings.privacy.title')}</h3>
          </div>
          <p class="text-gray-400 text-sm mb-4">{$t('settings.privacy.description')}</p>
          <div class="flex items-center justify-between gap-4">
            <span id="hide-from-feed-label" class="text-sm text-gray-400">{$t('settings.privacy.hide.toggle')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={hideFromFeed ?? false}
              aria-labelledby="hide-from-feed-label"
              disabled={hideFromFeed === null}
              on:click={() => (hideFromFeed = !hideFromFeed)}
              class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-40 {hideFromFeed ? 'bg-green-500' : 'bg-gray-600'}"
            >
              <span
                class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform {hideFromFeed ? 'translate-x-6' : 'translate-x-1'}"
              ></span>
            </button>
          </div>
          {#if loaded && hideFromFeed === null}
            <p class="text-red-400 text-sm mt-2">{$t('settings.privacy.hide.unavailable')}</p>
          {/if}
        </div>

        <!-- Shared save -->
        <div class="mt-6 space-y-2">
          {#if saveError}
            <p class="text-red-400 text-sm">{saveError}</p>
          {/if}
          {#if saved}
            <p class="text-green-400 text-sm">{$t('settings.saved')}</p>
          {/if}

          <button
            on:click={saveSettings}
            disabled={saving}
            class="w-full bg-green-600 hover:bg-green-500 disabled:bg-gray-700 disabled:text-gray-500 text-white font-semibold py-3 rounded-lg transition-colors"
          >
            {saving ? $t('settings.saving') : $t('settings.save')}
          </button>
        </div>
      </div>

      <!-- 2. Scrobbler token (ListenBrainz-compatible endpoint) -->
      <ScrobbleTokenCard />

      <!-- 3. Copying the legacy history into teal plays -->
      <HistoryCopyCard />

      <!-- 4. Language -->
      <div class="bg-gray-900 border border-gray-800 rounded-xl p-6">
        <div class="flex items-center gap-3 mb-4">
          <Globe size={18} strokeWidth={1.5} class="text-gray-400" />
          <h2 class="text-xl font-semibold text-white">{$t('settings.language.title')}</h2>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-sm text-gray-400">{$t('settings.language.label')}</span>
          <LangToggle />
        </div>
      </div>

      <!-- 4. Sign Out -->
      <div class="bg-gray-900 border border-gray-800 rounded-xl p-6">
        <button
          on:click={handleSignOut}
          class="w-full flex items-center justify-center gap-2 bg-red-900/20 hover:bg-red-900/40 border border-red-900/50 text-red-400 font-semibold py-3 rounded-lg transition-colors"
        >
          <LogOut size={20} />
          {$t('settings.signout')}
        </button>
      </div>
    </div>
  {:else}
    <div class="text-center text-gray-500">
      <p>{$t('settings.noauth')}</p>
      <a href="/" class="text-green-500 hover:underline mt-2 inline-block">{$t('settings.gotologin')}</a>
    </div>
  {/if}
</div>

<SetupHelpModal bind:show={showSetupModal} on:close={() => (showSetupModal = false)} />
