import { z } from "zod";
import {
  SEARCH_ADAPTER_TYPES,
  type SearchAdapterType,
} from "@/lib/search/adapter-types";
import { PI_WEB_ACCESS_PROVIDERS } from "@/lib/search/policy";

/**
 * Request contracts of the search settings API (design doc §7.2). Kept apart
 * from the admin service so they stay pure: they import no database client,
 * no adapter and no plugin host. The responses they answer with live in
 * search-settings-view, which also loads in the browser.
 */

const PLUGIN_CHANNEL = "pi-web-access-mcp";
const MAX_API_KEY_LENGTH = 512;
const adapterTypeSchema = z.enum(SEARCH_ADAPTER_TYPES);
const packageNamePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/**
 * Only the non-sensitive fields an adapter keeps in its public configuration
 * are accepted; anything else, a secret included, is an input error.
 */
function knownPublicConfig(
  id: SearchAdapterType,
  config: Record<string, unknown>
): boolean {
  // biome-ignore lint/style/useDefaultSwitchClause: the union is exhausted; keep the compiler's missing-case check
  switch (id) {
    case "deepseek":
    case "tavily":
      return Object.keys(config).length === 0;
    case PLUGIN_CHANNEL: {
      const keys = Object.keys(config);
      if (keys.some((key) => key !== "package" && key !== "provider")) {
        return false;
      }
      const { package: packageName, provider } = config;
      if (
        packageName !== undefined &&
        (typeof packageName !== "string" ||
          !packageNamePattern.test(packageName))
      ) {
        return false;
      }
      return (
        provider === undefined ||
        (PI_WEB_ACCESS_PROVIDERS as readonly unknown[]).includes(provider)
      );
    }
  }
}

export const searchSettingsPatchSchema = z
  .object({
    /** Channels left out of the request keep their saved rows. */
    channels: z
      .array(
        z
          .object({
            /** `replace` is the only action that may carry a new secret. */
            credential: z.discriminatedUnion("action", [
              z.object({ action: z.literal("keep") }).strict(),
              z.object({ action: z.literal("clear") }).strict(),
              z
                .object({
                  action: z.literal("replace"),
                  // A pasted key may keep surrounding whitespace; it is removed
                  // once, here. Whitespace inside a key is an input error.
                  apiKey: z
                    .string()
                    .transform((value) => value.trim())
                    .pipe(
                      z.string().min(1).max(MAX_API_KEY_LENGTH).regex(/^\S+$/u)
                    ),
                })
                .strict(),
            ]),
            credentialRef: z.string().uuid().nullable(),
            credentialSource: z.enum(["dedicated", "model-plugin"]),
            enabled: z.boolean(),
            id: adapterTypeSchema,
            publicConfig: z.record(z.string(), z.unknown()),
          })
          .strict()
      )
      .max(SEARCH_ADAPTER_TYPES.length),
    expectedRevision: z.number().int().min(0),
    settings: z
      .object({
        enabled: z.boolean(),
        fallbackChannelId: adapterTypeSchema.nullable(),
        fallbackEnabled: z.boolean(),
        primaryChannelId: adapterTypeSchema.nullable(),
      })
      .strict(),
  })
  .strict()
  .superRefine((body, context) => {
    const seen = new Set<SearchAdapterType>();
    body.channels.forEach((channel, index) => {
      const path = ["channels", index] as const;
      if (seen.has(channel.id)) {
        context.addIssue({
          code: "custom",
          message: "duplicate channel",
          path: [...path, "id"],
        });
      }
      seen.add(channel.id);
      if (!knownPublicConfig(channel.id, channel.publicConfig)) {
        context.addIssue({
          code: "custom",
          message: "unsupported public configuration",
          path: [...path, "publicConfig"],
        });
      }
      // The two credential sources are mutually exclusive: a referenced
      // installation lends its own key, so there is nothing to replace or clear.
      const contradictsSource =
        channel.credentialSource === "model-plugin"
          ? channel.credential.action !== "keep"
          : channel.credentialRef !== null;
      if (contradictsSource) {
        context.addIssue({
          code: "custom",
          message: "credential source contradicts the request",
          path: [...path, "credentialSource"],
        });
      }
    });
  });

export type SearchSettingsPatch = z.infer<typeof searchSettingsPatchSchema>;

/** Path parameter of the diagnostic endpoint: one of the fixed adapter types. */
export const searchChannelIdSchema = adapterTypeSchema;

/** Body of the diagnostic endpoint. */
export const searchChannelTestBodySchema = z
  .object({
    /** The channel revision the administrator is looking at. */
    expectedRevision: z.number().int().min(0),
  })
  .strict();
