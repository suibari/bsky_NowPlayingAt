<script lang="ts">
	import "../routes/layout.css";
	import { onMount } from "svelte";
	import { publicAgent } from "$lib/atproto";
	import { ensureConfig } from "$lib/bsky";
	import { agent, userProfile, authState, needsReauth } from "$lib/stores";
	import ReauthPrompt from "$lib/components/ReauthPrompt.svelte";
	import { Agent } from "@atproto/api";
	import { t } from "$lib/i18n";
	import { replaceState } from "$app/navigation";

	let mounted = false;

	// Set when /oauth/callback sends the browser back with ?auth_error=<code>.
	let authError: string | null = null;
	const AUTH_ERRORS: Record<string, string> = { restart: "auth.error.restart" };

	function readAuthError() {
		const url = new URL(window.location.href);
		const code = url.searchParams.get("auth_error");
		if (code === null) return;
		authError = AUTH_ERRORS[code] ?? AUTH_ERRORS.restart;
		url.searchParams.delete("auth_error");
		replaceState(url.pathname + url.search + url.hash, {});
	}

	// Any API answering 403 REAUTH_REQUIRED (a write with a pre-teal grant)
	// raises the re-sign-in prompt, whichever component made the call.
	function watchReauth() {
		const orig = window.fetch.bind(window);
		window.fetch = async (...args) => {
			const res = await orig(...args);
			if (res.status === 403) {
				res.clone().json().then((b) => {
					if (b?.message === "REAUTH_REQUIRED") needsReauth.set(true);
				}).catch(() => {});
			}
			return res;
		};
	}

	onMount(async () => {
		mounted = true;
		watchReauth();
		readAuthError();

		try {
			// Check session via server-side cookie
			const res = await fetch("/api/me");

			if (res.ok) {
				const data = await res.json();
				// Set a minimal agent-like object for client code that checks authState
				// Actual Bluesky calls go through server routes
				agent.set(new Agent({ service: 'https://public.api.bsky.app' }) as any);

				const profileRes = await publicAgent.getProfile({ actor: data.did });
				userProfile.set(profileRes.data);

				authState.set({ isLoading: false, error: null, isAuthenticated: true });
				console.log("Authenticated as:", data.did);

				needsReauth.set(!!data.needsReauth);
				if (!data.needsReauth) ensureConfig();
			} else {
				authState.set({ isLoading: false, error: null, isAuthenticated: false });
				console.log("Not authenticated");
			}
		} catch (e) {
			console.error("Auth init error:", e);
			authState.set({ isLoading: false, error: String(e), isAuthenticated: false });
		}
	});
</script>

{#if authError}
	<div role="alert" class="fixed inset-x-0 top-0 z-50 flex items-start gap-3 bg-red-900/95 px-4 py-3 text-sm text-white shadow-lg">
		<p class="flex-1">{$t(authError)}</p>
		<button class="shrink-0 underline" on:click={() => (authError = null)}>{$t("auth.error.close")}</button>
	</div>
{/if}

{#if $needsReauth && $userProfile}
	<ReauthPrompt handle={$userProfile.handle} />
{/if}

<div class="min-h-screen flex flex-col">
	<main class="flex-grow">
		<slot />
	</main>
</div>
