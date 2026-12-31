import { useSyncExternalStore } from 'react';
import type { TrackPlace } from './songGrid';
import { trackerEngine } from './trackerEngine';

const subscribe = (listener: () => void) => trackerEngine.subscribePlaces(listener);
const places = () => trackerEngine.heardPlaces();

/** Where each track is as heard now; all null while nothing plays. */
export const useHeardPlaces = (): readonly (TrackPlace | null)[] => useSyncExternalStore(subscribe, places, places);
