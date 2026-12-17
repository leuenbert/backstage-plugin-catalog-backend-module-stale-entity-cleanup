/*
 * Copyright 2026 The Stale Entity Cleanup Module Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  BackstageCredentials,
  LoggerService,
} from '@backstage/backend-plugin-api';
import {
  ENTITY_STATUS_CATALOG_PROCESSING_TYPE,
  QueryEntitiesInitialRequest,
} from '@backstage/catalog-client';
import {
  ANNOTATION_LOCATION,
  Entity,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import { stringifyError } from '@backstage/errors';
import {
  CatalogService,
  locationSpecToMetadataName,
} from '@backstage/plugin-catalog-node';
import { CandidateStore } from './CandidateStore';
import { LocationTargetChecker } from './LocationTargetChecker';

/**
 * Options that control what the cleaner removes.
 */
export interface StaleEntityCleanerOptions {
  dryRun: boolean;
  gracePeriodMs: number;
  maxDeletionsPerRun: number;
  maxBrokenLocationRatio: number;
  locations: { enabled: boolean; verifyTarget: boolean };
  orphans: { enabled: boolean };
}

/**
 * A summary of a single cleanup run.
 */
export interface StaleEntityCleanupResult {
  /** Registered locations whose target is missing, removed or not. */
  brokenLocations: string[];
  /** Location entities with a missing target that are not registered locations, and therefore cannot be removed here. */
  unregisteredBrokenLocations: string[];
  /** Registered locations that were removed (or would have been, in dry-run mode). */
  removedLocations: string[];
  /** Entities marked as orphaned. */
  orphans: string[];
  /** Orphaned entities that were removed (or would have been, in dry-run mode). */
  removedOrphans: string[];
  /** Set when location removal was skipped because too many were broken at once. */
  locationRemovalSuspended: boolean;
}

const ANNOTATION_ORPHAN = 'backstage.io/orphan';

// Below this many registered locations the ratio safeguard is not meaningful
const MIN_LOCATIONS_FOR_RATIO_CHECK = 4;
const BATCH_SIZE = 200;

/**
 * Finds and removes registered locations whose target no longer exists, as
 * well as orphaned entities, once they have stayed that way for a grace
 * period.
 *
 * When the catalog cannot read a location target, it keeps the location and
 * all entities that came from it exactly as they were, and shows a processing
 * error on the location. Those entities are never orphaned, so the catalog's
 * own orphan cleanup does not touch them. Removing the registered location
 * removes its location entity and, in turn, every entity that only it
 * referenced.
 */
export class StaleEntityCleaner {
  constructor(
    private readonly deps: {
      catalog: CatalogService;
      getCredentials: () => Promise<BackstageCredentials>;
      logger: LoggerService;
      store: CandidateStore;
      targetChecker: LocationTargetChecker;
      options: StaleEntityCleanerOptions;
      now?: () => Date;
    },
  ) {}

  async run(): Promise<StaleEntityCleanupResult> {
    const { options, logger } = this.deps;
    const now = this.deps.now?.() ?? new Date();
    const credentials = await this.deps.getCredentials();
    const budget = { remaining: options.maxDeletionsPerRun };

    const result: StaleEntityCleanupResult = {
      brokenLocations: [],
      unregisteredBrokenLocations: [],
      removedLocations: [],
      orphans: [],
      removedOrphans: [],
      locationRemovalSuspended: false,
    };

    if (options.locations.enabled) {
      await this.cleanLocations(now, credentials, budget, result);
    }
    if (options.orphans.enabled) {
      await this.cleanOrphans(now, credentials, budget, result);
    }

    const verb = options.dryRun ? 'would remove' : 'removed';
    if (
      result.brokenLocations.length ||
      result.unregisteredBrokenLocations.length ||
      result.orphans.length
    ) {
      logger.info(
        `Stale entity cleanup found ${result.brokenLocations.length} registered locations with missing targets, ` +
          `${result.unregisteredBrokenLocations.length} other locations with missing targets and ${result.orphans.length} orphaned entities; ` +
          `${verb} ${result.removedLocations.length} locations and ${result.removedOrphans.length} orphans`,
      );
    }

    return result;
  }

  private async cleanLocations(
    now: Date,
    credentials: BackstageCredentials,
    budget: { remaining: number },
    result: StaleEntityCleanupResult,
  ) {
    const { catalog, store, targetChecker, options, logger } = this.deps;

    const { items: rawLocations } = await catalog.getLocations(
      {},
      { credentials },
    );
    // Older catalog backends don't return the entity ref of each location
    const locations = rawLocations.map(l => ({
      ...l,
      entityRef: l.entityRef ?? computeLocationEntityRef(l.type, l.target),
    }));
    const locationsByEntityRef = new Map(
      locations.map(l => [l.entityRef.toLocaleLowerCase('en-US'), l]),
    );

    // Every location entity that currently fails to read its target
    const brokenEntityRefs = new Set<string>();
    for await (const page of listEntities(catalog, credentials, {
      filter: { kind: 'location' },
      fields: [
        'kind',
        'metadata.namespace',
        'metadata.name',
        'metadata.annotations',
        'status',
      ],
    })) {
      for (const entity of page) {
        if (hasNotFoundError(entity)) {
          const ref = stringifyEntityRef(entity);
          const key = ref.toLocaleLowerCase('en-US');
          brokenEntityRefs.add(key);
          if (!locationsByEntityRef.has(key)) {
            result.unregisteredBrokenLocations.push(ref);
            logger.warn(
              `Location ${ref} points to a target that does not exist, but it is not a registered location and cannot be removed automatically. ` +
                `Remove it from its source at ${
                  entity.metadata.annotations?.[ANNOTATION_LOCATION] ??
                  'an unknown location'
                } or from the app-config catalog locations.`,
            );
          }
        }
      }
    }

    const broken = locations.filter(l =>
      brokenEntityRefs.has(l.entityRef.toLocaleLowerCase('en-US')),
    );
    result.brokenLocations = broken.map(l => l.entityRef);

    const firstSeen = await store.sync(
      'missing-location',
      broken.map(l => l.entityRef),
      now,
    );

    if (
      locations.length >= MIN_LOCATIONS_FOR_RATIO_CHECK &&
      broken.length / locations.length > options.maxBrokenLocationRatio
    ) {
      result.locationRemovalSuspended = true;
      logger.warn(
        `Skipping removal of locations: ${broken.length} of ${locations.length} registered locations have missing targets, ` +
          `which is above the configured limit of ${Math.round(
            options.maxBrokenLocationRatio * 100,
          )}%. This usually means that an integration is unavailable or its credentials are no longer valid.`,
      );
      return;
    }

    for (const location of broken) {
      if (budget.remaining <= 0) {
        break;
      }
      const since = firstSeen.get(location.entityRef) ?? now;
      if (now.getTime() - since.getTime() < options.gracePeriodMs) {
        continue;
      }

      if (options.locations.verifyTarget) {
        const state = await targetChecker.check(location.type, location.target);
        if (state !== 'missing') {
          logger.info(
            `Keeping location ${location.type}:${location.target}: its target could not be confirmed as missing (${state})`,
          );
          continue;
        }
      }

      budget.remaining -= 1;
      result.removedLocations.push(location.entityRef);

      if (options.dryRun) {
        logger.info(
          `[dry run] Would remove location ${location.type}:${
            location.target
          }, missing since ${since.toISOString()}`,
        );
        continue;
      }

      try {
        await catalog.removeLocationById(location.id, { credentials });
        await store.remove('missing-location', [location.entityRef]);
        logger.info(
          `Removed location ${location.type}:${
            location.target
          }, missing since ${since.toISOString()}`,
        );
      } catch (error) {
        result.removedLocations.pop();
        logger.warn(
          `Failed to remove location ${location.type}:${
            location.target
          }, ${stringifyError(error)}`,
        );
      }
    }
  }

  private async cleanOrphans(
    now: Date,
    credentials: BackstageCredentials,
    budget: { remaining: number },
    result: StaleEntityCleanupResult,
  ) {
    const { catalog, store, options, logger } = this.deps;

    const orphans: { ref: string; uid: string }[] = [];
    for await (const page of listEntities(catalog, credentials, {
      filter: { [`metadata.annotations.${ANNOTATION_ORPHAN}`]: 'true' },
      fields: ['kind', 'metadata.namespace', 'metadata.name', 'metadata.uid'],
    })) {
      for (const entity of page) {
        if (entity.metadata.uid) {
          orphans.push({
            ref: stringifyEntityRef(entity),
            uid: entity.metadata.uid,
          });
        }
      }
    }
    result.orphans = orphans.map(o => o.ref);

    const firstSeen = await store.sync(
      'orphan',
      orphans.map(o => o.ref),
      now,
    );

    for (const orphan of orphans) {
      if (budget.remaining <= 0) {
        break;
      }
      const since = firstSeen.get(orphan.ref) ?? now;
      if (now.getTime() - since.getTime() < options.gracePeriodMs) {
        continue;
      }

      budget.remaining -= 1;
      result.removedOrphans.push(orphan.ref);

      if (options.dryRun) {
        logger.info(
          `[dry run] Would remove orphaned entity ${
            orphan.ref
          }, orphaned since ${since.toISOString()}`,
        );
        continue;
      }

      try {
        await catalog.removeEntityByUid(orphan.uid, { credentials });
        await store.remove('orphan', [orphan.ref]);
        logger.info(
          `Removed orphaned entity ${
            orphan.ref
          }, orphaned since ${since.toISOString()}`,
        );
      } catch (error) {
        result.removedOrphans.pop();
        logger.warn(
          `Failed to remove orphaned entity ${orphan.ref}, ${stringifyError(
            error,
          )}`,
        );
      }
    }
  }
}

function computeLocationEntityRef(type: string, target: string): string {
  return stringifyEntityRef({
    kind: 'Location',
    namespace: 'default',
    name: locationSpecToMetadataName({ type, target }),
  });
}

/**
 * Pages through entities with the query endpoint, which is available in a
 * wider range of catalog backend versions than entity streaming.
 */
async function* listEntities(
  catalog: CatalogService,
  credentials: BackstageCredentials,
  request: Pick<QueryEntitiesInitialRequest, 'filter' | 'fields'>,
): AsyncGenerator<Entity[]> {
  let response = await catalog.queryEntities(
    { ...request, limit: BATCH_SIZE },
    { credentials },
  );
  yield response.items;
  while (response.pageInfo.nextCursor) {
    response = await catalog.queryEntities(
      { cursor: response.pageInfo.nextCursor, limit: BATCH_SIZE },
      { credentials },
    );
    yield response.items;
  }
}

function hasNotFoundError(entity: Entity): boolean {
  const items = (entity as { status?: { items?: unknown[] } }).status?.items;
  if (!Array.isArray(items)) {
    return false;
  }
  return items.some(item => {
    const i = item as {
      type?: string;
      level?: string;
      error?: { name?: string };
    };
    return (
      i.type === ENTITY_STATUS_CATALOG_PROCESSING_TYPE &&
      i.level === 'error' &&
      i.error?.name === 'NotFoundError'
    );
  });
}
