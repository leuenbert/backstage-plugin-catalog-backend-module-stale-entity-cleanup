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
  readSchedulerServiceTaskScheduleDefinitionFromConfig,
  SchedulerServiceTaskScheduleDefinition,
} from '@backstage/backend-plugin-api';
import { Config, readDurationFromConfig } from '@backstage/config';
import { InputError } from '@backstage/errors';
import { durationToMilliseconds } from '@backstage/types';
import { StaleEntityCleanerOptions } from './StaleEntityCleaner';

const DEFAULT_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;

export function readStaleEntityCleanupConfig(config: Config): {
  options: StaleEntityCleanerOptions;
  schedule: SchedulerServiceTaskScheduleDefinition;
} {
  const c = config.getOptionalConfig('catalog.staleEntityCleanup');

  const gracePeriodMs = c?.has('gracePeriod')
    ? durationToMilliseconds(readDurationFromConfig(c, { key: 'gracePeriod' }))
    : DEFAULT_GRACE_PERIOD_MS;

  const maxDeletionsPerRun = c?.getOptionalNumber('maxDeletionsPerRun') ?? 50;
  if (!Number.isInteger(maxDeletionsPerRun) || maxDeletionsPerRun < 0) {
    throw new InputError(
      'catalog.staleEntityCleanup.maxDeletionsPerRun must be a non-negative integer',
    );
  }

  const maxBrokenLocationRatio =
    c?.getOptionalNumber('maxBrokenLocationRatio') ?? 0.5;
  if (!(maxBrokenLocationRatio >= 0 && maxBrokenLocationRatio <= 1)) {
    throw new InputError(
      'catalog.staleEntityCleanup.maxBrokenLocationRatio must be between 0 and 1',
    );
  }

  const schedule = c?.has('schedule')
    ? readSchedulerServiceTaskScheduleDefinitionFromConfig(
        c.getConfig('schedule'),
      )
    : {
        frequency: { minutes: 30 },
        timeout: { minutes: 10 },
        initialDelay: { minutes: 5 },
      };

  return {
    schedule,
    options: {
      dryRun: c?.getOptionalBoolean('dryRun') ?? false,
      gracePeriodMs,
      maxDeletionsPerRun,
      maxBrokenLocationRatio,
      locations: {
        enabled: c?.getOptionalBoolean('locations.enabled') ?? true,
        verifyTarget: c?.getOptionalBoolean('locations.verifyTarget') ?? true,
      },
      orphans: {
        enabled: c?.getOptionalBoolean('orphans.enabled') ?? true,
      },
    },
  };
}
