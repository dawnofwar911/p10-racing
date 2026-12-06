'use client';

import { useState, useEffect, Suspense, useCallback, useRef, useMemo } from 'react';
import { Container, Row, Col, Form, Card, Modal, Table, Badge } from 'react-bootstrap';
import { CURRENT_SEASON } from '@/lib/data';
import { ApiResult, displayTeamName, fetchLatestLineup } from '@/lib/api';
import { fetchStartingGrid } from '@/lib/grid';
import { Driver } from '@/lib/types';
import { fetchAllSimplifiedResults } from '@/lib/results';
import { triggerLightHaptic, triggerMediumHaptic, triggerSelectionHaptic } from '@/lib/utils/haptics';
import { createClient } from '@/lib/supabase/client';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { useSearchParams } from 'next/navigation';
import LoadingView from '@/components/LoadingView';
import { useNotification } from '@/components/Notification';
import { getDriverDisplayName } from '@/lib/utils/drivers';
import { getActiveRaceIndex, isRaceCacheStale, RACE_DURATION_MS } from '@/lib/utils/races';
import HowToPlayButton from '@/components/HowToPlayButton';
import { STORAGE_KEYS, getPredictionKey, getGridKey, getCommunityKey, setStorageItem, removeStorageItem } from '@/lib/utils/storage';
import { useAuth } from '@/components/AuthProvider';
import { sessionTracker } from '@/lib/utils/session';
import HapticButton from '@/components/HapticButton';
import HapticLink from '@/components/HapticLink';
import SwipeablePageLayout, { TabOption } from '@/components/SwipeablePageLayout';
import StandardPageHeader from '@/components/StandardPageHeader';
import { LayoutGrid, Target, Flame } from 'lucide-react';
import { useF1Data } from '@/lib/hooks/use-f1-data';
import { useRealtimeSync } from '@/lib/hooks/use-realtime-sync';
import { useSyncPredictions } from '@/lib/hooks/use-sync-predictions';
import { requestSyncNow } from '@/lib/utils/sync-queue';
import SelectionList from '@/components/SelectionList';
import { getPredictionDrivers } from '@/lib/lineup';
import LiveRaceCenter from '@/components/LiveRaceCenter';
import { motion, AnimatePresence } from 'framer-motion';
import styles from './page.module.css';
import { readSeasonStatus, writeSeasonStatus } from '@/lib/utils/season-status';

interface PredictRace {
  id: string;
  name: string;
  circuit: string;
  date: string;
  time: string;
  round: number;
}

interface CommunityPrediction {
  username: string;
  p10: string;
  dnf: string;
}

interface CommunityPredictionData {
  user_id: string;
  p10_driver_id: string;
  dnf_driver_id: string;
}

type PredictTab = 'grid' | 'p10' | 'dnf';

const PREDICTION_LOCK_BUFFER_MS = 2 * 60 * 1000; // 2 minutes after race start
const STATUS_CHECK_INTERVAL_MS = 30000; // 30 seconds

// --- SUB-COMPONENTS MOVED OUTSIDE TO PREVENT RE-RENDERING LOOPS ---

const GridView = ({ startingGrid, drivers }: { startingGrid: ApiResult[], drivers: Driver[] }) => (
  <Card className="f1-glass-card border-secondary border-opacity-50 h-100">
    <div className="f1-card-header d-flex justify-content-between align-items-center">
      <h3 className="extra-small mb-0 text-uppercase fw-bold text-danger letter-spacing-1">Starting Grid</h3>
      <span className="extra-small text-muted text-uppercase fw-bold">Target: P10</span>
    </div>
    <Card.Body className="p-2 bg-black bg-opacity-20">
      <div className="row g-2">
        {startingGrid.map((result) => {
          const pos = parseInt(result.position);
          const isLeft = pos % 2 !== 0;
          const isP10 = result.position === "10";
          const driverInfo = drivers.find(d => d.id === result.Driver.driverId);
          const teamColor = driverInfo?.color || '#B6BABD';
          return (
            <div key={result.Driver.driverId} className="col-6">
              <div 
                className={`position-relative p-0 rounded-3 overflow-hidden shadow-sm ${isP10 ? styles.gridItemP10 : styles.gridItem} ${!isLeft ? styles.gridItemRight : ''}`} 
                style={{ '--team-accent': teamColor } as React.CSSProperties}
              >
                <div className={styles.gridTeamLine}></div>
                <div className={`p-1 px-2 d-flex align-items-center ${styles.gridContent}`}>
                  <div className={`fw-bold me-1 ${isP10 ? 'text-danger' : 'text-muted'} ${styles.gridPos}`}>{result.position}</div>
                  <div className="flex-grow-1 overflow-hidden">
                    <div className="d-flex align-items-center gap-1">
                      <div className={`text-white fw-bold text-uppercase letter-spacing-1 text-truncate ${styles.gridDriverCode}`}>{result.Driver.code}</div>
                      {typeof result.penalty === 'number' && result.penalty > 0 && (
                        <span 
                          className="badge bg-warning text-dark font-monospace extra-small px-1 py-0 rounded"
                          style={{ fontSize: '0.62rem' }}
                          title={`Grid Penalty: +${result.penalty} places (Quali P${result.qualifyingPosition || '?'})`}
                        >
                          +{result.penalty}
                        </span>
                      )}
                    </div>
                    <div className={`text-muted extra-small text-uppercase fw-semibold text-truncate ${styles.gridTeamName}`}>{driverInfo?.team?.split(' ')[0] || displayTeamName(result.Constructor.name).split(' ')[0]}</div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Card.Body>
  </Card>
);

const SummaryPills = ({ drivers, p10Driver, dnfDriver, isSideBySide = false }: { drivers: Driver[], p10Driver: string, dnfDriver: string, isSideBySide?: boolean }) => (
  <div className={`d-flex flex-column ${isSideBySide ? 'flex-md-row' : ''} gap-2 mb-3 align-items-center justify-content-center`}>
    <div className={`p-2 px-3 bg-dark rounded-pill border border-secondary border-opacity-50 d-flex align-items-center justify-content-center ${styles.summaryPill}`}>
      <small className={`text-white opacity-50 text-uppercase fw-bold letter-spacing-1 me-2 ${styles.pillLabel}`}>P10</small>
      <div className="f1-driver-line me-2" style={{ '--team-color': drivers.find(d => d.id === p10Driver)?.color || '#B6BABD' } as React.CSSProperties}></div>
      <span className="fw-bold text-white small flex-grow-1 text-start ps-1">{getDriverDisplayName(p10Driver, drivers)}</span>
    </div>
    <div className={`p-2 px-3 bg-dark rounded-pill border border-secondary border-opacity-50 d-flex align-items-center justify-content-center ${styles.summaryPill}`}>
      <small className={`text-white opacity-50 text-uppercase fw-bold letter-spacing-1 me-2 ${styles.pillLabel}`}>DNF</small>
      <div className="f1-driver-line me-2" style={{ '--team-color': drivers.find(d => d.id === dnfDriver)?.color || '#B6BABD' } as React.CSSProperties}></div>
      <span className="text-danger fw-bold small flex-grow-1 text-start ps-1">{getDriverDisplayName(dnfDriver, drivers)}</span>
    </div>
  </div>
);

const HowToPlayModal = ({ show, onHide }: { show: boolean, onHide: () => void }) => (
  <Modal 
    show={show} 
    onHide={onHide} 
    centered 
    scrollable 
    contentClassName={`f1-glass-modal border-secondary border-opacity-50 mx-auto ${styles.modalContent}`}
  >
    <Modal.Header closeButton closeVariant="white" className="border-secondary border-opacity-25 px-3 py-2">
      <Modal.Title className="fw-bold text-uppercase letter-spacing-1 text-white fs-6">How to <span className="text-danger">Play</span></Modal.Title>
    </Modal.Header>
    <Modal.Body className="p-3">
      <section className="mb-3">
        <h3 className={`fw-bold text-danger text-uppercase letter-spacing-2 mb-1 ${styles.sectionTitle}`}>The Objective</h3>
        <p className="text-white opacity-75 extra-small mb-0">Predict the driver who finishes in <span className="fw-bold text-white">10th Place</span> and the driver who is the <span className="fw-bold text-danger">First DNF</span>.</p>
      </section>
      <section className="mb-3">
        <h3 className={`fw-bold text-danger text-uppercase letter-spacing-2 mb-2 ${styles.sectionTitle}`}>Scoring: P10 Finisher</h3>
        <div className="f1-premium-table-container">
          <Table variant="dark" size="sm" className={`f1-premium-table f1-premium-table-sm mb-0 extra-small`}>
            <thead>
              <tr>
                <th className="ps-3 border-0">Actual Finish</th>
                <th className="pe-3 text-end border-0">Points</th>
              </tr>
            </thead>
            <tbody>
              <tr className="bg-danger bg-opacity-10 fw-bold border-secondary border-opacity-10">
                <td className="ps-3">P10 (Exact)</td>
                <td className="pe-3 text-end text-danger">+25</td>
              </tr>
              {['18', '15', '12', '10', '8', '6', '4', '2', '1'].map((pts, i) => (
                <tr key={pts} className="border-secondary border-opacity-10">
                  <td className="ps-3 opacity-75">{i === 8 ? 'P1 or P19+' : `P${9-i} or P${11+i}`}</td>
                  <td className="pe-3 text-end text-white fw-bold">+{pts}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>
      <section>
        <h3 className={`fw-bold text-danger text-uppercase letter-spacing-2 mb-1 ${styles.sectionTitle}`}>Scoring: First DNF</h3>
        <p className="text-white opacity-75 extra-small mb-0">Get the first retirement correctly and earn <span className="fw-bold text-danger">+25 Points</span>.</p>
      </section>
    </Modal.Body>
    <Modal.Footer className="border-secondary border-opacity-25 p-2">
      <HapticButton variant="danger" className="w-100 fw-bold py-2 rounded-pill shadow-sm small" onClick={onHide}>GOT IT</HapticButton>
    </Modal.Footer>
  </Modal>
);

function PredictPage() {
  const supabase = createClient();
  const searchParams = useSearchParams();
  const { showNotification } = useNotification();
  const mountedRef = useRef(true);
  const howtoHandledRef = useRef(false);
  
  const { session, currentUser, displayName, isAuthLoading, syncVersion, triggerRefresh } = useAuth();
  const { drivers, calendar, driverForm, loading: f1Loading } = useF1Data(CURRENT_SEASON);

  // 1. Synchronous Cache Initialization
  const [nextRace, setNextRace] = useState<PredictRace | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const cached = localStorage.getItem(STORAGE_KEYS.CACHE_NEXT_RACE);
      return cached ? JSON.parse(cached) : null;
    } catch (e) {
      console.warn('Predict: Failed to parse race cache', e);
      return null;
    }
  });

  const [tempUsername, setTempUsername] = useState('');
  
  const [p10Driver, setP10Driver] = useState('');
  const [dnfDriver, setDnfDriver] = useState('');

  const [submitted, setSubmitted] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  
  const { prediction, loading: predictionsLoading, submitPrediction, pendingSync } = useSyncPredictions(nextRace?.id);

  // Sync loaded prediction to local state if not editing
  useEffect(() => {
    if (prediction && !isEditing) {
      setP10Driver(prediction.p10);
      setDnfDriver(prediction.dnf);
    }
  }, [prediction, isEditing]);

  const [loadingRace, setLoadingRace] = useState(!nextRace);
  // Season-end state from cache so the first paint already shows "Season Finished"
  // instead of flashing "Predictions Closed" until results have been fetched.
  const [cachedSeasonFinished] = useState(() => readSeasonStatus(CURRENT_SEASON)?.finished ?? false);
  const [isLocked, setIsLocked] = useState(cachedSeasonFinished);
  const [isRaceInProgress, setIsRaceInProgress] = useState(false);
  const [hasRaceFinished, setHasRaceFinished] = useState(false);
  const [startingGrid, setStartingGrid] = useState<ApiResult[]>([]);
  const [latestLineup, setLatestLineup] = useState<ApiResult[]>([]);

  // Who raced last time out: the fallback line-up until this weekend's grid is known.
  useEffect(() => {
    let cancelled = false;
    fetchLatestLineup(CURRENT_SEASON).then(entries => {
      if (!cancelled) setLatestLineup(entries);
    });
    return () => { cancelled = true; };
  }, []);

  // Only offer drivers actually entered this weekend (grid once known, else the latest race),
  // with their current car numbers. Existing picks always stay visible.
  const predictDrivers = useMemo(
    () => getPredictionDrivers(
      drivers,
      startingGrid.length >= 10 ? startingGrid : latestLineup,
      [p10Driver, dnfDriver]
    ),
    [drivers, startingGrid, latestLineup, p10Driver, dnfDriver]
  );
  const [existingPlayers, setExistingPlayers] = useState<string[]>([]);
  const [communityPredictions, setCommunityPredictions] = useState<CommunityPrediction[]>([]);
  const [showHowToPlay, setShowHowToPlay] = useState(false);
  const [isSeasonFinished, setIsSeasonFinished] = useState(cachedSeasonFinished);
  const [resultsVersion, setResultsVersion] = useState(0);

  const [activeTab, setActiveTab] = useState<PredictTab>('p10');

  const handleRaceFinish = useCallback(() => {
    setHasRaceFinished(true);
  }, []);

  // Lifecycle status
  useEffect(() => {
    mountedRef.current = true;
    
    // Periodic refresh of results to catch "Smart Finish" transitions
    // More aggressive during race window (1 min) vs idle (5 mins)
    const getInterval = () => isRaceInProgress ? 60 * 1000 : 5 * 60 * 1000;
    
    const refreshTimer = setInterval(() => {
      setResultsVersion(v => v + 1);
    }, getInterval());

    // Re-setup interval if isRaceInProgress changes
    return () => {
      mountedRef.current = false;
      clearInterval(refreshTimer);
    };
  }, [isRaceInProgress]);

  useEffect(() => {
    if (!nextRace) return;

    const calculateStatus = () => {
      const now = new Date().getTime();
      const targetStr = `${nextRace.date}T${nextRace.time}`;
      const target = new Date(targetStr).getTime();
      const fourHoursLater = target + RACE_DURATION_MS;
      
      const lockTime = target + PREDICTION_LOCK_BUFFER_MS;
      setIsLocked(now > lockTime);
      setIsRaceInProgress(now > target && now < fourHoursLater);
    };

    calculateStatus();
    const timer = setInterval(calculateStatus, STATUS_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [nextRace]);

  useEffect(() => {
    if (searchParams.get('howto') === 'true' && !howtoHandledRef.current) {
      setShowHowToPlay(true);
      howtoHandledRef.current = true;
    }
  }, [searchParams]);

  const init = useCallback(async () => {
    if (f1Loading) return;
    
    let cachedRace: PredictRace | null = null;
    let hasCachedGrid = false;

    // 1. Optimistic cache load (Immediate)
    if (typeof window !== 'undefined') {
      const cachedRaceStr = localStorage.getItem(STORAGE_KEYS.CACHE_NEXT_RACE);
      if (cachedRaceStr && mountedRef.current) {
        try {
          cachedRace = JSON.parse(cachedRaceStr) as PredictRace;
          const cachedGrid = localStorage.getItem(getGridKey(cachedRace.round));
          if (cachedGrid) {
            try {
              const parsedGrid = JSON.parse(cachedGrid);
              if (Array.isArray(parsedGrid) && parsedGrid.length > 0 && parsedGrid.length <= 22) {
                setStartingGrid(parsedGrid);
                hasCachedGrid = true;
                setActiveTab('grid');
              } else {
                localStorage.removeItem(getGridKey(cachedRace.round));
              }
            } catch (e) {
              console.warn('Predict: Failed to parse cached grid', e);
            }
          }

          const cachedCommunity = localStorage.getItem(getCommunityKey(cachedRace.round));
          if (cachedCommunity) {
            try {
              setCommunityPredictions(JSON.parse(cachedCommunity));
            } catch (e) {
              console.warn('Predict: Failed to parse cached community picks', e);
            }
          }
        } catch (e) { console.error('Predict: Error parsing cached race or community', e); }
      }
    }

    const fingerprint = session?.user.id || currentUser || 'guest';
    const isFirstView = sessionTracker.isFirstView('predict', fingerprint);
    
    // Check if the current cached race is still valid (not more than 4 hours past start)
    const isCacheStale = nextRace ? isRaceCacheStale(nextRace) : false;

    const hasData = (nextRace || cachedRace) && (drivers.length >= 20) && (startingGrid.length > 0 || hasCachedGrid);
    
    // Optimization: Skip full init if we already have data, it's not the first view, and cache is NOT stale.
    // BUT: If resultsVersion > 0, we are doing a periodic refresh, so we MUST proceed to check for results.
    if (!isFirstView && hasData && p10Driver && dnfDriver && !isCacheStale && resultsVersion === 0) {
      if (mountedRef.current) setLoadingRace(false);
      // Revalidate starting grid in background so penalties/positions stay fresh
      const activeRace = nextRace || cachedRace;
      if (activeRace && drivers.length >= 20) {
        fetchStartingGrid({
          season: CURRENT_SEASON,
          round: activeRace.round,
          raceDate: activeRace.date,
          allDrivers: drivers,
          supabase
        }).then(freshGrid => {
          if (mountedRef.current && freshGrid.length > 0) {
            setStartingGrid(freshGrid);
            localStorage.setItem(getGridKey(activeRace.round), JSON.stringify(freshGrid));
          }
        }).catch(err => console.warn('Predict: Background grid revalidation error', err));
      }
      return;
    }

    try {
      const raceResultsMap = await fetchAllSimplifiedResults();

      if (mountedRef.current) {
        if (calendar.length > 0) {
          const now = new Date();
          const { index: activeIndex, isSeasonFinished: finished } = getActiveRaceIndex(calendar, raceResultsMap, now);
          setIsSeasonFinished(finished);
          if (Object.keys(raceResultsMap).length > 0) writeSeasonStatus(CURRENT_SEASON, finished);

          const upcoming = calendar[activeIndex];
          const currentRace: PredictRace = {
            id: upcoming.round,
            name: upcoming.raceName,
            circuit: upcoming.Circuit.circuitName,
            date: upcoming.date,
            time: upcoming.time || '00:00:00Z',
            round: parseInt(upcoming.round)
          };
          
          setNextRace(prev => {
            if (prev?.id === currentRace.id && prev?.date === currentRace.date && prev?.time === currentRace.time) return prev;
            return currentRace;
          });
          setStorageItem(STORAGE_KEYS.CACHE_NEXT_RACE, JSON.stringify(currentRace));

          const raceStartTime = new Date(`${currentRace.date}T${currentRace.time}`);
          const lockTime = new Date(raceStartTime.getTime() + PREDICTION_LOCK_BUFFER_MS);
          if (now > lockTime || finished) {
            setIsLocked(true);
          }

          const finalGrid = await fetchStartingGrid({
            season: CURRENT_SEASON,
            round: currentRace.round,
            raceDate: currentRace.date,
            allDrivers: drivers,
            supabase
          });
          if (mountedRef.current) {
            setStartingGrid(finalGrid);
            localStorage.setItem(getGridKey(currentRace.round), JSON.stringify(finalGrid));
            if (finalGrid.length > 0 && !hasCachedGrid) setActiveTab('grid');
          }

          const { data: dbPreds } = await supabase.from('predictions').select('user_id, p10_driver_id, dnf_driver_id').eq('race_id', `${CURRENT_SEASON}_${currentRace.id}`);
          let formattedDbPreds: CommunityPrediction[] = [];
          const userIds = (dbPreds as unknown as CommunityPredictionData[] || []).map(p => p.user_id);

          if (userIds.length > 0) {
            const { data: profiles } = await supabase.from('profiles').select('id, username').in('id', userIds);
            const profilesMap = new Map<string, string | null>((profiles || []).map(p => [p.id, p.username]));
            formattedDbPreds = (dbPreds as unknown as CommunityPredictionData[] || []).map((p) => ({
              username: profilesMap.get(p.user_id) || 'Unknown',
              p10: p.p10_driver_id,
              dnf: p.dnf_driver_id
            }));
          }

          const otherDbPreds = formattedDbPreds.filter(p => p.username !== displayName);
          
          let playersList: string[] = [];
          try {
            const stored = localStorage.getItem(STORAGE_KEYS.PLAYERS_LIST);
            playersList = stored ? JSON.parse(stored) : [];
          } catch (e) {
            console.warn('Predict: Failed to parse players list during init', e);
          }

          const localPreds = (Array.isArray(playersList) ? playersList : []).filter((p: string) => p !== displayName).map((p: string) => {
            try {
              const pred = localStorage.getItem(getPredictionKey(CURRENT_SEASON, p, currentRace.id));
              return pred ? JSON.parse(pred) : null;
            } catch (e) {
              console.warn(`Predict: Failed to parse prediction for ${p}`, e);
              return null;
            }
          }).filter(p => p !== null);
          
          const combinedCommunity = [...otherDbPreds, ...localPreds.map(p => ({ username: p.username, p10: p.p10, dnf: p.dnf }))];
          if (mountedRef.current) {
            setCommunityPredictions(combinedCommunity);
            localStorage.setItem(getCommunityKey(currentRace.round), JSON.stringify(combinedCommunity));
          }
          sessionTracker.markInitialLoadComplete();
        }
      }
    } catch (error) {
      console.error('Predict: Init error:', error);
    } finally {
      if (mountedRef.current) {
        setLoadingRace(false);
      }
    }

    let parsedPlayers: string[] = [];
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.PLAYERS_LIST);
      parsedPlayers = stored ? JSON.parse(stored) : [];
    } catch (e) {
      console.warn('Predict: Failed to parse players list at end of init', e);
    }
    
    if (mountedRef.current) setExistingPlayers((Array.isArray(parsedPlayers) ? parsedPlayers : []).filter((p: string) => typeof p === 'string' && p.trim().length >= 3));
  }, [supabase, session, displayName, currentUser, f1Loading, calendar.length, drivers.length, nextRace?.id, startingGrid.length, isEditing, p10Driver, dnfDriver, syncVersion, resultsVersion, isRaceInProgress]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    init();
    const handleResume = () => {
      console.log('Predict: App resumed, refreshing data...');
      triggerRefresh();
    };
    window.addEventListener('p10:app_resume', handleResume);
    return () => window.removeEventListener('p10:app_resume', handleResume);
  }, [init, triggerRefresh]);

  // Real-time subscription
  useRealtimeSync(useCallback(() => init(), [init]));

  const performSubmit = async (p10: string, dnf: string) => {
    if (!p10 || !dnf || !nextRace) {
      console.error('Predict: Attempted submit with missing data', { p10, dnf, nextRace });
      return;
    }

    console.log('Predict: Submitting prediction...', { p10, dnf, raceId: nextRace.id });
    const success = await submitPrediction(p10, dnf);
    if (success) {
      setSubmitted(true);
      setIsEditing(false);
    }
  };

  const selectUser = (name: string) => {
    triggerSelectionHaptic();
    setStorageItem(STORAGE_KEYS.CURRENT_USER, name);
    if (!nextRace) return;
    const finalized = localStorage.getItem(getPredictionKey(CURRENT_SEASON, name, nextRace.id));
    if (finalized) {
      const parsed = JSON.parse(finalized);
      setP10Driver(parsed.p10);
      setDnfDriver(parsed.dnf);
      setIsEditing(false);
    } else {
      setP10Driver('');
      setDnfDriver('');
      setIsEditing(true);
    }
  };

  const handleGuestLogin = (e: React.FormEvent) => {
    e.preventDefault();
    triggerMediumHaptic();
    const cleanName = tempUsername.trim();
    if (cleanName.length >= 3) {
      selectUser(cleanName);
    } else {
      showNotification('Name must be at least 3 characters.', 'error');
    }
  };

  const handleSwitchGuest = () => {
    triggerLightHaptic();
    removeStorageItem(STORAGE_KEYS.CURRENT_USER);
    setTempUsername('');
  };

  const handleShare = async () => {
    if (!nextRace) return;
    triggerMediumHaptic();
    const p10Name = getDriverDisplayName(p10Driver, drivers as Driver[]);
    const dnfName = getDriverDisplayName(dnfDriver, drivers as Driver[]);
    const text = `🏎️ My P10 Racing Picks for the ${nextRace.name}!\n\n🎯 P10 Finisher: ${p10Name}\n🔥 First DNF: ${dnfName}\n\nCan you master the midfield? #P10Racing`;
    
    try {
      await Share.share({ title: 'P10 Racing Predictions', text: text, url: 'https://p10racing.app/predict', dialogTitle: 'Share your Picks' });
    } catch (error) {
      console.log('Share dismissed or failed:', error);
      if (!Capacitor.isNativePlatform() && !navigator.share && navigator.clipboard) {
        navigator.clipboard.writeText(text + '\n\nhttps://p10racing.app/predict');
        showNotification('Picks copied to clipboard!', 'success');
      }
    }
  };

  const handleP10Select = (id: string) => {
    triggerSelectionHaptic();
    setP10Driver(id);
    setTimeout(() => {
      if (mountedRef.current) setActiveTab('dnf');
    }, 300);
  };

  const handleDnfSelect = (id: string) => {
    triggerSelectionHaptic();
    setDnfDriver(id);
    // If we're not locked and have both picks, auto-submit after a small delay
    if (!isLocked && p10Driver) {
      setTimeout(() => {
        if (mountedRef.current) {
          // Pass 'id' directly to avoid closure/stale state issues
          performSubmit(p10Driver, id);
        }
      }, 300);
    }
  };

  // 1. Optimistic Render Check: If we have a cached race and we know who the user is,
  // we can show the UI immediately (either the summary or the pick list).
  const isOptimisticReady = !!nextRace && (!!prediction || !!currentUser);

  if (loadingRace || (isAuthLoading && !isOptimisticReady) || (predictionsLoading && !isOptimisticReady)) {
    return <LoadingView />;
  }

  const getGuestSelection = () => {
    if (typeof window === 'undefined' || !nextRace) return null;
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.PLAYERS_LIST);
      const players: string[] = stored ? JSON.parse(stored) : [];
      if (!Array.isArray(players)) return null;

      for (const player of players) {
        const key = getPredictionKey(CURRENT_SEASON, player, nextRace.id);
        const val = localStorage.getItem(key);
        if (val) {
          try {
            return JSON.parse(val) as CommunityPrediction;
          } catch (e) {
            console.warn(`Predict: Failed to parse guest selection for ${player}`, e);
          }
        }
      }
    } catch (e) { 
      console.warn('Predict: Failed to parse players list in guest selection', e);
      return null; 
    }
    return null; 
  };
  const guestSelection = getGuestSelection();

  // Determine effective picks to avoid 1-render gap during state sync
  const effectiveP10 = !isEditing ? (prediction?.p10 || p10Driver) : p10Driver;
  const effectiveDNF = !isEditing ? (prediction?.dnf || dnfDriver) : dnfDriver;
  const hasPicks = !!effectiveP10 && !!effectiveDNF;
  const showSummary = (submitted || hasPicks) && !isEditing;

  const summaryView = (
    <>
      <StandardPageHeader
        title="Predictions"
        subtitle={
          <span className="text-truncate d-block">
            {nextRace?.name} • {displayName}
          </span>
        }
        icon={<Target size={24} />}
        rightElement={
          <div className="d-flex gap-2 align-items-center">
            {!isLocked && !session && (<HapticButton variant="outline-warning" size="sm" onClick={handleSwitchGuest} className="rounded-pill small">Switch</HapticButton>)}
            <HowToPlayButton onClick={() => { triggerLightHaptic(); setShowHowToPlay(true); }} />
          </div>
        }
      />
      <div className="text-center mt-3">
        <Card className={`p-4 border-${isLocked ? 'danger' : 'success'} bg-dark mb-4 shadow-sm mx-auto ${styles.glassCard}`}>
          <div className="display-6 mb-2">{isSeasonFinished ? '🏆' : (hasRaceFinished ? '🏁' : (isLocked ? '🔒' : '✅'))}</div>
          <h2 className="h4 mb-3 fw-bold">
            {isSeasonFinished ? 'Season Finished' : (hasRaceFinished ? 'Results Pending' : (isLocked ? 'Predictions Closed' : (submitted ? 'Locked and Loaded!' : 'Current Picks')))}
          </h2>
          
          <AnimatePresence>
            {hasRaceFinished && !isSeasonFinished && (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className={`mb-4 text-center p-3 rounded-4 ${styles.resultsPendingContainer}`}
              >
                <Badge bg="success" className={`px-3 py-2 text-uppercase letter-spacing-1 shadow-sm mb-3 ${styles.resultsPendingBadge}`}>
                  RESULTS PENDING
                </Badge>
                
                <div className="text-white fw-bold small mb-3">Live Race Concluded. Verification in progress.</div>
                
                {/* Embedded Picks Summary */}
                <div className="d-flex justify-content-center gap-2 mb-2">
                  <div className="text-center px-2 py-1 bg-black bg-opacity-20 rounded-3 border border-secondary border-opacity-10">
                    <div className={`extra-small text-muted text-uppercase fw-bold mb-1 ${styles.miniLabel}`}>Your P10</div>
                    <Badge bg="dark" className={`text-uppercase ${styles.badgePillSmall}`}>
                      {drivers.find(d => d.id === effectiveP10)?.code || '---'}
                    </Badge>
                  </div>
                  <div className="text-center px-2 py-1 bg-black bg-opacity-20 rounded-3 border border-secondary border-opacity-10">
                    <div className={`extra-small text-muted text-uppercase fw-bold mb-1 ${styles.miniLabel}`}>Your DNF</div>
                    <Badge bg="danger" className={`bg-opacity-10 text-danger border border-danger border-opacity-25 text-uppercase ${styles.badgePillSmall}`}>
                      {drivers.find(d => d.id === effectiveDNF)?.code || '---'}
                    </Badge>
                  </div>
                </div>
                
                <p className="text-muted extra-small mt-2 mb-3">Official points will be applied automatically once verified.</p>
                
                <div className="pt-2 border-top border-secondary border-opacity-10">
                  <HapticButton 
                    variant="success" 
                    className={`w-100 py-2 fw-bold shadow-sm rounded-pill small ${styles.shareButton}`} 
                    onClick={handleShare}
                  >
                    SHARE YOUR PICKS ↗
                  </HapticButton>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          
          <Row className="text-start justify-content-center">
            {isRaceInProgress && !hasRaceFinished && (
              <Col xs={12} className="mb-2">
                <LiveRaceCenter 
                  p10Prediction={effectiveP10} 
                  dnfPrediction={effectiveDNF} 
                  drivers={drivers} 
                  isRaceInProgress={isRaceInProgress} 
                  onRaceFinish={handleRaceFinish}
                />
              </Col>
            )}
            {!hasRaceFinished && (
              <Col xs={12} lg={isLocked ? 6 : 8} className="mb-4">
                <div className="p-4 border border-secondary rounded bg-dark bg-opacity-50 h-100 shadow-sm">
                  <h3 className="h6 mb-4 text-uppercase border-bottom border-secondary pb-3 fw-bold text-danger letter-spacing-1 text-center">
                    Your Selection {isLocked && '🔒'}
                  </h3>
                  {hasPicks ? <SummaryPills drivers={drivers} p10Driver={effectiveP10} dnfDriver={effectiveDNF} isSideBySide={true} /> : <p className="text-warning small mb-0 text-center">No prediction submitted.</p>}
                  {hasPicks && pendingSync && !isLocked && (
                    <div role="alert" data-testid="unsynced-warning" className="mt-3 p-3 rounded-3 border border-warning text-warning small text-center">
                      <div className="fw-bold mb-1">⚠️ Not saved to the leaderboard yet</div>
                      <div className="mb-2">This pick is only on this device. It must sync before the race starts to count.</div>
                      <HapticButton variant="outline-warning" size="sm" className="rounded-pill" onClick={() => requestSyncNow()}>Retry now</HapticButton>
                    </div>
                  )}
                  {hasPicks && !session && !isLocked && (
                    <p data-testid="guest-local-note" className="mt-3 mb-0 text-warning small text-center">Saved on this device only. Sign in to count on the leaderboard.</p>
                  )}
                  
                  {!isSeasonFinished && hasPicks && (
                    <div className="mt-4 text-center">
                      <HapticButton variant="success" className={`w-100 py-2 fw-bold shadow-sm rounded-pill small ${styles.shareButton}`} onClick={handleShare}>SHARE YOUR PICKS ↗</HapticButton>
                    </div>
                  )}
                </div>
              </Col>
            )}

            {isLocked && (
              <Col xs={12} lg={6} className="mb-4">
                <div className="f1-glass-card border-secondary border-opacity-50 h-100">
                  <div className="f1-card-header text-center text-danger">Community</div>
                  <div className="p-3">
                    {communityPredictions.length > 0 ? (
                      <div className="table-responsive">
                        <Table variant="dark" hover className="f1-premium-table f1-premium-table-sm mb-0">
                          <thead>
                            <tr>
                              <th className="ps-3 border-0">Player</th>
                              <th className="text-center border-0">P10</th>
                              <th className="text-center border-0">DNF</th>
                            </tr>
                          </thead>
                          <tbody>{communityPredictions.map((pred, idx) => (
                            <tr key={idx}>
                              <td className="ps-3 text-white fw-bold small">{pred.username}</td>
                              <td className="text-center">
                                <div className="d-flex align-items-center justify-content-center gap-2">
                                  <div className={styles.communityDriverLine} style={{ '--team-color': drivers.find(d => d.id === pred.p10)?.color || '#B6BABD' } as React.CSSProperties}></div>
                                  <span className="badge bg-secondary bg-opacity-25 rounded-pill px-2 py-1 extra-small">{drivers.find(d => d.id === pred.p10)?.code || pred.p10}</span>
                                </div>
                              </td>
                              <td className="text-center">
                                <div className="d-flex align-items-center justify-content-center gap-2">
                                  <div className={styles.communityDriverLine} style={{ '--team-color': drivers.find(d => d.id === pred.dnf)?.color || '#B6BABD' } as React.CSSProperties}></div>
                                  <span className="badge bg-danger bg-opacity-10 text-danger rounded-pill px-2 py-1 border border-danger border-opacity-25 extra-small">{drivers.find(d => d.id === pred.dnf)?.code || pred.dnf}</span>
                                </div>
                              </td>
                            </tr>
                          ))}</tbody>
                        </Table>
                      </div>
                    ) : <p className="text-muted small text-center py-4">Only you so far!</p>}
                  </div>
                </div>
              </Col>
            )}

          </Row>
        </Card>
        <div className="d-flex justify-content-center gap-3">
          {!isLocked && (
            <HapticButton variant="outline-danger" size="lg" onClick={() => { setIsEditing(true); setSubmitted(false); setActiveTab('p10'); }} className="px-5 fw-bold rounded-pill">
              Change Picks
            </HapticButton>
          )}
          <HapticLink 
            href="/"
            className="btn btn-outline-light btn-lg px-5 fw-bold rounded-pill text-decoration-none d-inline-flex align-items-center justify-content-center"
          >
            Back Home
          </HapticLink>
        </div>
      </div>
    </>
  );

  const tabs: TabOption<PredictTab>[] = [];
  if (startingGrid.length > 0) {
    tabs.push({ id: 'grid', label: 'Grid', icon: <LayoutGrid size={16} /> });
  }
  tabs.push({ id: 'p10', label: 'Pick P10', icon: <Target size={16} /> });
  tabs.push({ id: 'dnf', label: 'Pick DNF', icon: <Flame size={16} /> });

  if (!session && !currentUser) {
    return (
      <>
        <Container className={`mt-2 mt-md-3 mb-4 ${styles.pageContainer}`}>
          <StandardPageHeader
            title="Predictions"
            subtitle="Who is Predicting?"
            icon={<Target size={24} />}
          />
          <Row className="justify-content-center mt-4">
            <Col md={6} lg={5}>
              <Card className="p-4 border-secondary shadow-lg overflow-hidden">
                <div className="mb-4">
                  <HapticLink 
                    href="/auth"
                    className="btn btn-f1 w-100 py-3 fw-bold mb-2 shadow-sm text-decoration-none d-inline-flex align-items-center justify-content-center"
                  >
                    SIGN IN / CREATE ACCOUNT
                  </HapticLink>
                  <p className="text-center text-muted small mt-2">Recommended to save your picks forever.</p>
                </div>

                {guestSelection && (
                  <div className="mb-4 p-3 bg-danger bg-opacity-10 border border-danger border-opacity-25 rounded text-center">
                    <div className="text-danger small fw-bold text-uppercase mb-2">Unsaved Picks Found!</div>
                    <div className="d-flex justify-content-center gap-3">
                      <div className="text-center">
                        <div className="extra-small text-muted text-uppercase fw-bold">P10</div>
                        <div className="fw-bold">{getDriverDisplayName(guestSelection.p10, drivers)}</div>
                      </div>
                      <div className="border-start border-secondary opacity-25"></div>
                      <div className="text-center">
                        <div className="extra-small text-muted text-uppercase fw-bold">DNF</div>
                        <div className="fw-bold text-danger">{getDriverDisplayName(guestSelection.dnf, drivers)}</div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="text-center mb-4">
                  <hr className="border-secondary opacity-25" />
                  <span className={`bg-dark px-2 text-muted small position-relative ${styles.orDivider}`}>OR PLAY AS GUEST</span>
                </div>

                {existingPlayers.length > 0 && (
                  <div className="mb-4 text-center">
                    <Form.Label className="text-muted small text-uppercase fw-bold mb-3">Continue as Recent Player</Form.Label>
                    <div className="d-flex flex-wrap justify-content-center gap-2">
                      {existingPlayers.map(p => (
                        <HapticButton key={p} variant="outline-light" size="sm" onClick={() => selectUser(p)} className="rounded-pill px-3 fw-bold">{p}</HapticButton>
                      ))}
                    </div>
                  </div>
                )}

                <Form onSubmit={handleGuestLogin}>
                  <Form.Group className="mb-3">
                    <Form.Label className="small text-uppercase fw-bold opacity-75">New Guest Name</Form.Label>
                    <Form.Control 
                      type="text" 
                      placeholder="Enter name" 
                      value={tempUsername} 
                      onChange={(e) => setTempUsername(e.target.value)} 
                      minLength={3} 
                      required 
                      className="bg-dark text-white border-secondary py-2 shadow-sm" 
                    />
                  </Form.Group>
                  <HapticButton haptic="medium" type="submit" variant="outline-danger" className="w-100 py-2 fw-bold shadow-sm rounded-pill">
                    PLAY AS GUEST
                  </HapticButton>
                </Form>
              </Card>
            </Col>
          </Row>
        </Container>
        <HowToPlayModal show={showHowToPlay} onHide={() => setShowHowToPlay(false)} />
      </>
    );
  }

  if (showSummary || isLocked) {
    return (
      <>
        <Container className={`mt-2 mt-md-3 mb-4 ${styles.pageContainer}`}>
          {summaryView}
        </Container>
        <HowToPlayModal show={showHowToPlay} onHide={() => setShowHowToPlay(false)} />
      </>
    );
  }

  // CUSTOM SPLIT LAYOUT FOR LARGE SCREENS
  const splitLayout = (
    <div className="w-100">
      <Row className="g-4">
        {startingGrid.length > 0 && (
          <Col xs={12} className="mb-2">
            <GridView startingGrid={startingGrid} drivers={drivers} />
          </Col>
        )}
        <Col xs={12} md={6}>
          <SelectionList type="p10" currentPick={p10Driver} onSelect={handleP10Select} drivers={predictDrivers} driverForm={driverForm} />
        </Col>
        <Col xs={12} md={6} className={!p10Driver ? 'opacity-25' : 'opacity-100 transition-all'}>
          <SelectionList 
            type="dnf" 
            currentPick={dnfDriver} 
            onSelect={handleDnfSelect} 
            drivers={predictDrivers}
            driverForm={driverForm}
            isHighlighted={!!p10Driver && !dnfDriver}
          />
        </Col>
      </Row>
    </div>
  );

  return (
    <>
      <SwipeablePageLayout
        title="Predictions"
        subtitle={
          <span className="text-truncate d-block">
            {nextRace?.name} • {displayName}
          </span>
        }
        icon={<Target size={24} />}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabs={tabs}
        onRefresh={undefined}
        splitOnWide={true}
        customSplitLayout={splitLayout}
        rightElement={
          <div className="d-flex gap-2 align-items-center">
            {isEditing && (
              <HapticButton variant="outline-danger" size="sm" onClick={() => setIsEditing(false)} className="rounded-pill px-3 fw-bold small">Cancel</HapticButton>
            )}
            {!isLocked && !session && (<HapticButton variant="outline-warning" size="sm" onClick={handleSwitchGuest} className="rounded-pill small">Switch</HapticButton>)}
            <HowToPlayButton onClick={() => { triggerLightHaptic(); setShowHowToPlay(true); }} />
          </div>
        }
      >
        <div className={`mt-3 flex-grow-1 d-flex flex-column mb-5 ${styles.predictTabContent}`}>
          {activeTab === 'grid' && startingGrid.length > 0 && <GridView startingGrid={startingGrid} drivers={drivers} />}
          {activeTab === 'p10' && <SelectionList type="p10" currentPick={p10Driver} onSelect={handleP10Select} drivers={predictDrivers} driverForm={driverForm} />}
          {activeTab === 'dnf' && <SelectionList type="dnf" currentPick={dnfDriver} onSelect={handleDnfSelect} drivers={predictDrivers} driverForm={driverForm} />}
        </div>
      </SwipeablePageLayout>

      <HowToPlayModal show={showHowToPlay} onHide={() => setShowHowToPlay(false)} />
    </>
  );
}

export default function PredictPageWrapper() {
  return (
    <Suspense fallback={
      <div className={`container mt-2 mt-md-3 ${styles.pageContainer}`}>
        <LoadingView text="Loading Predictor..." />
      </div>
    }>
      <PredictPage />
    </Suspense>
  );
}
