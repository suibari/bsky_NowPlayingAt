<script lang="ts">
  // Reactions, comment + #NowPlaying and "add to playlist" for one track,
  // opened over the page instead of under the card: a bottom sheet on phones,
  // a centred dialog on wider screens. The feed behind it does not move.
  import { createEventDispatcher, onDestroy, tick } from "svelte";
  import { X } from "lucide-svelte";
  import TrackActionPane from "$lib/components/TrackActionPane.svelte";
  import { PLACEHOLDER_ART } from "$lib/artwork";
  import { t } from "$lib/i18n";
  import type { Track } from "$lib/music";

  export let open = false;
  export let track: Track;
  export let subjectUri: string;
  export let postUri: string | undefined = undefined;
  export let initialReactions: any[] = [];
  export let isProcessing = false;

  const dispatch = createEventDispatcher();

  let panel: HTMLDivElement | undefined;

  function close() {
    open = false;
    dispatch("close");
  }

  // Close once a #NowPlaying finishes, so the result is seen in the feed.
  let wasProcessing = false;
  $: {
    if (wasProcessing && !isProcessing && open) close();
    wasProcessing = isProcessing;
  }

  // Keep the page behind from scrolling while the sheet is up.
  let lockedScroll = false;
  $: if (typeof document !== "undefined") {
    if (open && !lockedScroll) {
      document.body.style.overflow = "hidden";
      lockedScroll = true;
      tick().then(() => panel?.focus());
    } else if (!open && lockedScroll) {
      document.body.style.overflow = "";
      lockedScroll = false;
    }
  }
  onDestroy(() => {
    if (lockedScroll) document.body.style.overflow = "";
  });

  // Render under <body>: a transformed or clipped ancestor (feed animations,
  // overflow-hidden mosaics) would otherwise trap a position:fixed overlay.
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  function onImgError(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (!img.src.endsWith(PLACEHOLDER_ART)) img.src = PLACEHOLDER_ART;
  }
</script>

<svelte:window on:keydown={(e) => open && e.key === "Escape" && close()} />

{#if open}
  <div use:portal class="fixed inset-0 z-[70] flex items-end md:items-center justify-center">
    <!-- Backdrop -->
    <button
      type="button"
      class="absolute inset-0 bg-black/70 backdrop-blur-sm sheet-backdrop cursor-default"
      aria-label={$t('track.sheet.close')}
      tabindex="-1"
      on:click={close}
    ></button>

    <div
      bind:this={panel}
      role="dialog"
      aria-modal="true"
      aria-label={track.title}
      tabindex="-1"
      class="sheet-panel relative w-full md:max-w-md max-h-[85vh] flex flex-col bg-gray-900 border border-gray-700 rounded-t-2xl md:rounded-2xl shadow-2xl focus:outline-none"
    >
      <!-- Grab handle (phones) -->
      <div class="md:hidden flex justify-center pt-2">
        <div class="w-10 h-1 rounded-full bg-gray-700"></div>
      </div>

      <!-- Track header -->
      <div class="flex items-center gap-3 p-4 pb-3 border-b border-gray-800">
        <img
          src={track.artworkUrl || PLACEHOLDER_ART}
          alt=""
          class="w-14 h-14 rounded-md object-cover bg-gray-800 shrink-0"
          on:error={onImgError}
        />
        <div class="min-w-0 grow">
          <p class="font-semibold text-white truncate leading-tight">{track.title}</p>
          <p class="text-sm text-gray-400 truncate">
            <a
              href="/artist/{encodeURIComponent(track.artist)}"
              class="hover:underline decoration-green-500 underline-offset-2"
              on:click={close}
            >{track.artist}</a>
          </p>
          {#if track.album}
            <p class="text-xs text-gray-500 truncate">{track.album}</p>
          {/if}
        </div>
        <button
          type="button"
          on:click={close}
          class="self-start shrink-0 p-1.5 -mr-1.5 rounded-full text-gray-400 hover:text-white hover:bg-gray-800"
          aria-label={$t('track.sheet.close')}
        >
          <X size={20} />
        </button>
      </div>

      <!-- Actions -->
      <div
        class="flex flex-col gap-4 p-4 overflow-y-auto"
        style="padding-bottom: max(1rem, env(safe-area-inset-bottom));"
      >
        <TrackActionPane
          {subjectUri}
          {postUri}
          {track}
          {initialReactions}
          {isProcessing}
          inlinePicker
          on:nowPlaying
          on:reaction
          on:addToPlaylist={(e) => {
            dispatch("addToPlaylist", e.detail);
            close();
          }}
        />
      </div>
    </div>
  </div>
{/if}

<style>
  .sheet-backdrop {
    animation: fade 0.15s ease-out;
  }
  .sheet-panel {
    animation: slide-up 0.2s ease-out;
  }
  @media (min-width: 768px) {
    .sheet-panel {
      animation: pop 0.15s ease-out;
    }
  }
  @keyframes fade {
    from { opacity: 0; }
  }
  @keyframes slide-up {
    from { transform: translateY(100%); }
  }
  @keyframes pop {
    from { opacity: 0; transform: scale(0.97); }
  }
</style>
