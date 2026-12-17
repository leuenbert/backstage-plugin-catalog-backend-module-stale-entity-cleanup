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

import { mockServices, TestDatabases } from '@backstage/backend-test-utils';
import { Location } from '@backstage/catalog-client';
import { Entity } from '@backstage/catalog-model';
import { locationSpecToMetadataName } from '@backstage/plugin-catalog-node';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { DatabaseCandidateStore } from './CandidateStore';
import { LocationTargetState } from './LocationTargetChecker';
import {
  StaleEntityCleaner,
  StaleEntityCleanerOptions,
} from './StaleEntityCleaner';

jest.setTimeout(60_000);

const HOUR = 60 * 60 * 1000;

function locationEntity(name: string, notFound: boolean): Entity {
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Location',
    metadata: {
      name,
      namespace: 'default',
      uid: `uid-${name}`,
      annotations: {
        'backstage.io/managed-by-location': `url:https://x/${name}`,
      },
    },
    spec: { type: 'url', target: `https://x/${name}.yaml` },
    ...(notFound && {
      status: {
        items: [
          {
            type: 'backstage.io/catalog-processing',
            level: 'error',
            message: 'NotFoundError: Unable to read url',
            error: { name: 'NotFoundError', message: 'Unable to read url' },
          },
        ],
      },
    }),
  } as Entity;
}

function component(name: string, orphan: boolean): Entity {
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Component',
    metadata: {
      name,
      namespace: 'default',
      uid: `uid-${name}`,
      annotations: orphan ? { 'backstage.io/orphan': 'true' } : {},
    },
    spec: { type: 'service', owner: 'me', lifecycle: 'production' },
  };
}

function registered(name: string): Location {
  return {
    id: `id-${name}`,
    type: 'url',
    target: `https://x/${name}.yaml`,
    entityRef: `location:default/${name}`,
  };
}

const defaultOptions: StaleEntityCleanerOptions = {
  dryRun: false,
  gracePeriodMs: 24 * HOUR,
  maxDeletionsPerRun: 50,
  maxBrokenLocationRatio: 0.5,
  locations: { enabled: true, verifyTarget: true },
  orphans: { enabled: true },
};

describe.each(TestDatabases.create().eachSupportedId())(
  'StaleEntityCleaner, %p',
  databaseId => {
    const databases = TestDatabases.create();

    async function setup(opts: {
      entities: Entity[];
      locations: Location[];
      targetState?: LocationTargetState;
      options?: Partial<StaleEntityCleanerOptions>;
    }) {
      const knex = await databases.init(databaseId);
      const store = await DatabaseCandidateStore.create(knex);
      const catalog = catalogServiceMock({ entities: opts.entities });
      let locations = [...opts.locations];
      jest
        .spyOn(catalog, 'getLocations')
        .mockImplementation(async () => ({ items: locations }));
      const removeLocationById = jest
        .spyOn(catalog, 'removeLocationById')
        .mockImplementation(async id => {
          locations = locations.filter(l => l.id !== id);
        });
      const removeEntityByUid = jest.spyOn(catalog, 'removeEntityByUid');
      const check = jest.fn(async () => opts.targetState ?? 'missing');
      let now = new Date('2026-01-01T00:00:00Z');

      const cleaner = new StaleEntityCleaner({
        catalog,
        getCredentials: async () =>
          mockServices.auth().getOwnServiceCredentials(),
        logger: mockServices.logger.mock(),
        store,
        targetChecker: { check },
        options: { ...defaultOptions, ...opts.options },
        now: () => now,
      });

      return {
        catalog,
        cleaner,
        check,
        removeLocationById,
        removeEntityByUid,
        advance(ms: number) {
          now = new Date(now.getTime() + ms);
        },
      };
    }

    it('removes broken registered locations and orphans after the grace period', async () => {
      const t = await setup({
        entities: [
          locationEntity('broken', true),
          locationEntity('healthy', false),
          locationEntity('nested-broken', true),
          locationEntity('other', false),
          component('orphan', true),
          component('fine', false),
        ],
        locations: [
          registered('broken'),
          registered('healthy'),
          registered('other'),
        ],
      });

      // First sighting starts the grace period
      let result = await t.cleaner.run();
      expect(result.brokenLocations).toEqual(['location:default/broken']);
      expect(result.unregisteredBrokenLocations).toEqual([
        'location:default/nested-broken',
      ]);
      expect(result.orphans).toEqual(['component:default/orphan']);
      expect(result.removedLocations).toEqual([]);
      expect(result.removedOrphans).toEqual([]);
      expect(t.removeLocationById).not.toHaveBeenCalled();

      t.advance(23 * HOUR);
      result = await t.cleaner.run();
      expect(result.removedLocations).toEqual([]);

      t.advance(2 * HOUR);
      result = await t.cleaner.run();
      expect(result.removedLocations).toEqual(['location:default/broken']);
      expect(result.removedOrphans).toEqual(['component:default/orphan']);
      expect(t.check).toHaveBeenCalledWith('url', 'https://x/broken.yaml');
      expect(t.removeLocationById).toHaveBeenCalledTimes(1);
      expect(t.removeLocationById).toHaveBeenCalledWith(
        'id-broken',
        expect.anything(),
      );
      expect(t.removeEntityByUid).toHaveBeenCalledWith(
        'uid-orphan',
        expect.anything(),
      );
      await expect(
        t.catalog.getEntityByRef('component:default/orphan'),
      ).resolves.toBeUndefined();
    });

    it('keeps locations that are not confirmed missing, and does nothing in dry-run mode', async () => {
      const unconfirmed = await setup({
        entities: [locationEntity('broken', true)],
        locations: [registered('broken')],
        targetState: 'present',
      });
      await unconfirmed.cleaner.run();
      unconfirmed.advance(25 * HOUR);
      let result = await unconfirmed.cleaner.run();
      expect(result.brokenLocations).toEqual(['location:default/broken']);
      expect(result.removedLocations).toEqual([]);
      expect(unconfirmed.removeLocationById).not.toHaveBeenCalled();

      // Older catalog backends don't return the entity ref of a location
      const legacyName = locationSpecToMetadataName({
        type: 'url',
        target: 'https://x/broken.yaml',
      });
      const dryRun = await setup({
        entities: [
          {
            ...locationEntity('broken', true),
            metadata: {
              ...locationEntity('broken', true).metadata,
              name: legacyName,
            },
          },
          component('orphan', true),
        ],
        locations: [{ ...registered('broken'), entityRef: undefined as any }],
        options: { dryRun: true, gracePeriodMs: 0 },
      });
      result = await dryRun.cleaner.run();
      expect(result.removedLocations).toEqual([
        `location:default/${legacyName}`,
      ]);
      expect(result.removedOrphans).toEqual(['component:default/orphan']);
      expect(dryRun.removeLocationById).not.toHaveBeenCalled();
      expect(dryRun.removeEntityByUid).not.toHaveBeenCalled();
    });

    it('suspends location removal when too many locations are broken at once, and respects the deletion limit', async () => {
      const outage = await setup({
        entities: ['a', 'b', 'c', 'd'].map(n => locationEntity(n, n !== 'd')),
        locations: ['a', 'b', 'c', 'd'].map(registered),
        options: { gracePeriodMs: 0 },
      });
      let result = await outage.cleaner.run();
      expect(result.locationRemovalSuspended).toBe(true);
      expect(result.brokenLocations).toHaveLength(3);
      expect(outage.removeLocationById).not.toHaveBeenCalled();

      const limited = await setup({
        entities: [
          ...['a', 'b', 'c', 'd'].map(n => locationEntity(n, n === 'a')),
          component('o1', true),
          component('o2', true),
        ],
        locations: ['a', 'b', 'c', 'd'].map(registered),
        options: { gracePeriodMs: 0, maxDeletionsPerRun: 2 },
      });
      result = await limited.cleaner.run();
      expect(result.removedLocations).toEqual(['location:default/a']);
      expect(result.removedOrphans).toHaveLength(1);
    });

    it('restarts the grace period when a location recovers', async () => {
      const entities = [locationEntity('flaky', true)];
      const t = await setup({ entities, locations: [registered('flaky')] });
      await t.cleaner.run();

      // Recovered: the error is gone
      jest.spyOn(t.catalog, 'queryEntities').mockResolvedValueOnce({
        items: [locationEntity('flaky', false)],
        totalItems: 1,
        pageInfo: {},
      });
      t.advance(12 * HOUR);
      await t.cleaner.run();

      // Broken again
      t.advance(13 * HOUR);
      const result = await t.cleaner.run();
      expect(result.brokenLocations).toEqual(['location:default/flaky']);
      expect(result.removedLocations).toEqual([]);
    });
  },
);
