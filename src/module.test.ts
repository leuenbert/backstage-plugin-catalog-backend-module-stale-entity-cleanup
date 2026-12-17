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

import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { readStaleEntityCleanupConfig } from './config';
import { catalogModuleStaleEntityCleanup } from './module';

describe('catalogModuleStaleEntityCleanup', () => {
  it('schedules the cleanup task using the configured schedule', async () => {
    const scheduler = mockServices.scheduler.mock();

    await startTestBackend({
      features: [
        catalogModuleStaleEntityCleanup,
        catalogServiceMock.factory(),
        scheduler.factory,
        mockServices.rootConfig.factory({
          data: {
            catalog: {
              staleEntityCleanup: {
                schedule: { frequency: { minutes: 5 }, timeout: 'PT1M' },
              },
            },
          },
        }),
      ],
    });

    expect(scheduler.scheduleTask).toHaveBeenCalledTimes(1);
    expect(scheduler.scheduleTask).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'catalog-stale-entity-cleanup',
        frequency: { minutes: 5 },
        timeout: { minutes: 1 },
      }),
    );
  });

  it('reads configuration with safe defaults and rejects invalid values', () => {
    expect(readStaleEntityCleanupConfig(new ConfigReader({}))).toEqual({
      schedule: {
        frequency: { minutes: 30 },
        timeout: { minutes: 10 },
        initialDelay: { minutes: 5 },
      },
      options: {
        dryRun: false,
        gracePeriodMs: 24 * 60 * 60 * 1000,
        maxDeletionsPerRun: 50,
        maxBrokenLocationRatio: 0.5,
        locations: { enabled: true, verifyTarget: true },
        orphans: { enabled: true },
      },
    });

    const custom = readStaleEntityCleanupConfig(
      new ConfigReader({
        catalog: {
          staleEntityCleanup: {
            dryRun: true,
            gracePeriod: { days: 3 },
            locations: { verifyTarget: false },
            orphans: { enabled: false },
          },
        },
      }),
    );
    expect(custom.options).toMatchObject({
      dryRun: true,
      gracePeriodMs: 3 * 24 * 60 * 60 * 1000,
      locations: { enabled: true, verifyTarget: false },
      orphans: { enabled: false },
    });

    expect(() =>
      readStaleEntityCleanupConfig(
        new ConfigReader({
          catalog: { staleEntityCleanup: { maxBrokenLocationRatio: 2 } },
        }),
      ),
    ).toThrow(/maxBrokenLocationRatio/);
  });
});
