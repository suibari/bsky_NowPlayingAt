<script lang="ts">
	import "../routes/layout.css";
	import { onMount } from "svelte";
	import { publicAgent } from "$lib/atproto";
	import { ensureConfig } from "$lib/bsky";
	import { agent, userProfile, authState, needsReauth } from "$lib/stores";
	import ReauthPrompt from "$lib/components/ReauthPrompt.svelte";
	import { Agent } from "@atproto/api";

	let mounted = false;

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

{#if $needsReauth && $userProfile}
	<ReauthPrompt handle={$userProfile.handle} />
{/if}

<div class="min-h-screen flex flex-col">
	<main class="flex-grow">
		<slot />
	</main>
</div>
