// Providers (config `providers`): finding the provider of a model choice. A
// model is always identified by {provider: name, model: id}, as the same id
// may exist at several providers. Settings and messages stored before
// several providers existed have no provider name: they belong to the first
// provider of the configuration (config.fallbackProvider).

/** Name used when none is stored (first configured provider, even if ignored). */
export function fallbackProvider(config) {
  return config?.fallbackProvider ?? config?.providers?.[0]?.name ?? null;
}

/** Names of the usable providers, in the order of the configuration. */
export const providerNames = (config) => (config?.providers ?? []).map((p) => p.name);

/**
 * A usable provider by name (null / undefined = the first one configured).
 * @returns {object|null} null when it was renamed, removed or ignored at
 *   startup (key not found): never replaced by another one silently
 */
export function findProvider(config, name) {
  const wanted = name ?? fallbackProvider(config);
  return (config?.providers ?? []).find((p) => p.name === wanted) ?? null;
}

/**
 * Model chosen in settings, or the default model when they have none.
 * @returns {{provider: string|null, model: string|null}}
 */
export function modelRef(config, settings) {
  if (settings?.model) return { provider: settings.provider ?? fallbackProvider(config), model: settings.model };
  return { provider: config?.defaultModel?.provider ?? null, model: config?.defaultModel?.model ?? null };
}

/** Value of a model choice in a form: encoded provider name, "/", model id. */
export const modelKey = ({ provider, model }) => `${encodeURIComponent(provider ?? '')}/${model}`;

/** Model choice from its form value, or null. */
export function parseModelKey(value) {
  const slash = typeof value === 'string' ? value.indexOf('/') : -1;
  if (slash < 1 || slash === value.length - 1) return null;
  try {
    return { provider: decodeURIComponent(value.slice(0, slash)), model: value.slice(slash + 1) };
  } catch {
    return null;
  }
}
