import { z } from "zod";
import {
	type Attempt,
	type Config,
	type Profile,
	id,
	requireFact,
} from "../../domain/core.js";
import { json } from "../orca/command.js";

export function catalog(value: unknown, profile: Profile) {
	const data = z
		.object({
			agent: z.literal(profile.agent),
			listingNamesConfiguredModel: z.boolean(),
			models: z.array(
				z.object({ id: z.string(), isDefault: z.boolean().optional() }),
			),
		})
		.parse(value);
	const routes = data.models.filter((m) => m.isDefault);
	if (!data.listingNamesConfiguredModel || routes.length !== 1)
		return "MODEL_UNVERIFIED";
	const raw = routes[0].id;
	try {
		const [provider, model] = z
			.tuple([id, id])
			.parse(profile.agent === "dsh" ? JSON.parse(raw) : raw.split("/"));
		if (!profile.provider) return "MODEL_UNVERIFIED";
		return provider === profile.provider && model === profile.model
			? "configured_match"
			: "configured_mismatch";
	} catch {
		return "MODEL_UNVERIFIED";
	}
}
export function profiles(c: Config) {
	const results: Record<string, string> = {};
	for (const [role, p] of Object.entries(c.profiles))
		if (p)
			results[role] = catalog(
				json(c, ["agent", "models", "--agent", p.agent]),
				p,
			);
	return results;
}
export function bindRoute(
	a: Attempt,
	session: string | null,
	actual: Attempt["actual"],
	history: Attempt[],
) {
	requireFact(
		session &&
			actual &&
			id.safeParse(session).success &&
			id.safeParse(actual.provider).success &&
			actual.model === a.requested.model &&
			(!a.requested.provider || a.requested.provider === actual.provider),
		"MODEL_UNVERIFIED",
	);
	requireFact(
		(!a.session || session === a.session) &&
			(!a.actual || a.actual.provider === actual.provider) &&
			!history.some((other) => other !== a && other.session === session),
		"SESSION_CONFLICT",
	);
	a.session = session;
	a.actual = actual;
}
