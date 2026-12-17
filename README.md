# Catalog Backend Module: Stale Entity Cleanup

This catalog backend module removes registered locations whose target no longer exists, and the entities that only they provided. It can also remove orphaned entities.

When the file behind a registered location is deleted or moved, the catalog keeps the location and all entities that came from it unchanged, and shows a `NotFoundError` on the location. These entities are not orphaned, so the catalog's own orphan removal does not affect them. This module removes such locations after a grace period.

> This is a community module and is not part of the official Backstage project.

## Compatibility

Built and tested against Backstage 1.58 (`@backstage/plugin-catalog-backend` 4.x, `@backstage/backend-defaults` 0.20) on Node.js 24. It requires the new backend system. Older releases may work but are not tested.

## Installation

The module is distributed as a package tarball attached to each [GitHub release](https://github.com/leuenbert/backstage-plugin-catalog-backend-module-stale-entity-cleanup/releases). Install it into your backend from the release URL:

```bash title="from your Backstage root directory"
yarn --cwd packages/backend add backstage-plugin-catalog-backend-module-stale-entity-cleanup@https://github.com/leuenbert/backstage-plugin-catalog-backend-module-stale-entity-cleanup/releases/download/v0.1.0/backstage-plugin-catalog-backend-module-stale-entity-cleanup-0.1.0.tgz
```

Then add it to your backend:

```ts title="packages/backend/src/index.ts"
backend.add(import('@backstage/plugin-catalog-backend'));
backend.add(
  import('backstage-plugin-catalog-backend-module-stale-entity-cleanup'),
);
```

To try it safely first, enable dry-run mode, which only logs what would be removed:

```yaml title="app-config.yaml"
catalog:
  staleEntityCleanup:
    dryRun: true
```

## How it works

On each run the module:

1. Finds registered locations whose location entity has a `NotFoundError` processing error.
2. Records when each one was first seen broken. This time is stored in the catalog database, so it survives restarts and is shared between backend instances. If a location recovers, its grace period starts over the next time it breaks.
3. Once a location has been broken for longer than the grace period, reads its target again to confirm that it is still missing. Only `url` and `file` locations can be confirmed this way.
4. Removes the location. The catalog then removes the location entity and every entity that no other location provides.

Some locations can't be removed by the module: those from `catalog.locations` in your app-config, and those listed inside another catalog file. The module logs a warning for each of these so that you can remove them from their source.

The module also removes entities marked with the `backstage.io/orphan` annotation once they have been orphaned for longer than the grace period. With the default `catalog.orphanStrategy` of `delete` the catalog removes orphans by itself, so this only matters if you have set it to `keep`.

### Safeguards

Some providers, for example GitHub, respond with "not found" when credentials are missing or have expired. To prevent mass removal in that case, the module removes no locations in a run where more than `maxBrokenLocationRatio` of all registered locations are broken. It also removes at most `maxDeletionsPerRun` locations and orphans per run.

Use `dryRun: true` to see what the module would remove before turning it on. Candidates are logged with the `[dry run]` prefix.

## Configuration

All settings are optional.

```yaml title="app-config.yaml"
catalog:
  staleEntityCleanup:
    # Only log what would be removed. Default: false
    dryRun: false
    # How long an entity must stay stale before removal. Default: 24 hours
    gracePeriod: { hours: 24 }
    # Maximum removals per run. Default: 50
    maxDeletionsPerRun: 50
    # Pause location removal if more than this fraction of locations are broken. Default: 0.5
    maxBrokenLocationRatio: 0.5
    # How often the cleanup runs. Default: every 30 minutes
    schedule:
      frequency: { minutes: 30 }
      timeout: { minutes: 10 }
      initialDelay: { minutes: 5 }
    locations:
      # Remove registered locations whose target is missing. Default: true
      enabled: true
      # Read the target again before removal. Default: true
      verifyTarget: true
    orphans:
      # Remove orphaned entities. Default: true
      enabled: true
```

## Development

```bash
corepack enable
yarn install
yarn tsc
yarn lint
yarn test
```

To build a release tarball:

```bash
yarn tsc && yarn build && yarn pack --out %s-%v.tgz
```

## License

Apache-2.0
