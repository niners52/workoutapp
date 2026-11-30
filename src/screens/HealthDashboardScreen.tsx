/**
 * Home: the health dashboard. Three tiers, read top to bottom in a few seconds:
 * today's guardrails, this week's training and body, then the medical layer.
 * Every tile links out to detail instead of expanding in place.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { format, parseISO, startOfWeek } from 'date-fns';
import { colors, typography, spacing, commonStyles } from '../theme';
import { Button, Card } from '../components/common';
import { useWorkoutBarPadding } from '../components/workout';
import { useWorkout } from '../contexts/WorkoutContext';
import {
  BodyWeightTileView,
  CalciumTileView,
  CaloriesTileView,
  CarbsTileView,
  DayVerdictCard,
  DeloadBanner,
  FatTileView,
  LoggingTileView,
  ProteinTileView,
  RemindersCard,
  SleepTileView,
  SodiumTileView,
} from '../components/health';
import { useData } from '../contexts/DataContext';
import {
  bodyWeightTile,
  calciumTile,
  caloriesTile,
  carbsTile,
  dayVerdict,
  fatTile,
  loggingTile,
  openReminders,
  proteinTile,
  sleepTile,
  sodiumTile,
  weeklyVolumeView,
  type SleepInput,
} from '../services/healthDashboard';
import { loadNutrition, loadSleep, type NutritionLoad } from '../services/healthDashboardData';
import { getLocalReminders, loadReminders, setReminderDone } from '../services/healthReminders';
import { computeWeeklyVolume } from '../services/analytics';
import {
  dismissMissedExercise,
  dismissSwapPromotion,
  getDismissedSwapPromotions,
  getExercises,
  getExerciseSwaps,
  getMissedExerciseDismissals,
  getRoutines,
  getSets,
  getTemplates,
  getFlexEdits,
  getFlexLocationId,
  getLastUsedLocationId,
  getLocations,
  saveFlexEdits,
  setFlexLocationId,
  getUserSettings,
  getWorkouts,
  replaceExerciseInTemplates,
} from '../services/storage';
import { findRecurringSwaps, type RecurringSwap } from '../services/recurringSwaps';
import { calculateAllMuscleStrengthLevels, getStartSnapshotCutoff, strengthActiveSince } from '../services/strengthStandards';
import { strengthHighlights, type StrengthHighlight } from '../services/strengthProgress';
import { StrengthProgressCard } from '../components/strength';
import { useBodyWeight } from '../hooks/useBodyWeight';
import { syncTemplate } from '../services/syncService';
import { getTrainingWeekStart } from '../services/missedExercises';
import { routineChanges, type RoutineChange } from '../services/routineChanges';
import { FlexCard, GoalsCard, NextUpCard, RecurringSwapCard, RoutineChangesCard } from '../components/goals';
import { ThisWeekCard } from '../components/health/ThisWeekCard';
import { editsForWeek, flexWeekKey, withAdded, withRemoved, type FlexEdits } from '../services/flexPlan';
import { buildFlex, buildWeek, type WeekView } from '../services/rotationWeek';
import type { Exercise, Routine, Template, UserSettings, Workout, WorkoutSet } from '../types';
import { remainingPlan, thisWeekRows, type ThisWeekRow } from '../services/thisWeek';
import { InsightsCard } from '../components/insights/InsightsCard';
import { syncNutritionFromHealthKit } from '../services/nutritionSync';
import { syncSleepFromHealthKit } from '../services/sleepSync';
import { importHealthKitBodyWeights } from '../services/bodyWeightImport';
import { requestProgressTab } from '../services/calendarFocus';
import { DEFAULT_HEALTH_TARGETS, TRAVEL_LOCATION_ID, type HealthReminder, type MuscleGroupVolume, type WorkoutLocation } from '../types';
import { RootStackParamList } from '../navigation/types';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;

/** Home re-reads Apple Health at most this often; pull-to-refresh always does. */
const FOCUS_SYNC_INTERVAL_MS = 15 * 60 * 1000;
/** Room kept under the scroll content for the pinned Start Workout button. */
const START_BUTTON_HEIGHT = 80;

export function HealthDashboardScreen() {
  const navigation = useNavigation<NavigationProp>();
  const { userSettings, bodyMeasurements, refreshBodyMeasurements, refreshTemplates } = useData();
  const { isWorkoutActive, startWorkout } = useWorkout();
  const { weightLbs: bodyWeightLbs } = useBodyWeight();
  const workoutBarPadding = useWorkoutBarPadding();
  const targets = userSettings.healthTargets ?? DEFAULT_HEALTH_TARGETS;
  const weekStartDay = userSettings.weekStartDay;

  const [now, setNow] = useState(() => new Date());
  const [nutrition, setNutrition] = useState<NutritionLoad | null>(null);
  const [volume, setVolume] = useState<MuscleGroupVolume[] | null>(null);
  const [volumeError, setVolumeError] = useState(false);
  const [weekRows, setWeekRows] = useState<ThisWeekRow[] | null>(null);
  // Flex is recomputed on the phone whenever the gym or an edit changes, so the
  // week's raw inputs are kept rather than re-read from storage each tap.
  // The week's rotation and raw inputs: Flex is recomputed on the phone when
  // the gym or an edit changes, without re-reading storage.
  const [week, setWeek] = useState<WeekView | null>(null);
  const [flexInputs, setFlexInputs] = useState<{
    routine: Routine;
    templates: Template[];
    workouts: Workout[];
    sets: WorkoutSet[];
    exercises: Exercise[];
    volume: MuscleGroupVolume[];
    settings: UserSettings;
  } | null>(null);
  const [flexLocations, setFlexLocations] = useState<WorkoutLocation[]>([]);
  const [flexLocation, setFlexLocation] = useState<string | undefined>(undefined);
  const [flexEdits, setFlexEdits] = useState<FlexEdits | null>(null);
  const [changes, setChanges] = useState<RoutineChange[] | null>(null);
  const [recurringSwaps, setRecurringSwaps] = useState<RecurringSwap[] | null>(null);
  const [strength, setStrength] = useState<StrengthHighlight[] | null>(null);
  const [sleep, setSleep] = useState<SleepInput | null>(null);
  const [reminders, setReminders] = useState<HealthReminder[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Time-of-day copy (17:00 evening budget, 19:00 logging check) flips while open.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Reads storage rather than DataContext, which the active workout does not
  // update. The set history is large, so it is read once per visit (not again
  // after the Apple Health sync, which never changes sets) and shared by both views.
  const loadTraining = useCallback(async () => {
    try {
      const [sets, workouts, exercises, settings, locationId, routines, templates, swaps, swapDismissals, locations, edits, savedFlexLocation] =
        await Promise.all([
          getSets(),
          getWorkouts(),
          getExercises(),
          getUserSettings(),
          getLastUsedLocationId(),
          getRoutines(),
          getTemplates(),
          getExerciseSwaps(),
          getDismissedSwapPromotions(),
          getLocations(),
          getFlexEdits(),
          getFlexLocationId(),
        ]);
      // Same counting rules as the Weekly Volume panel.
      const now = new Date();
      const muscleGroups = computeWeeklyVolume(sets, workouts, exercises, settings, now).muscleGroups;
      setVolume(muscleGroups);
      setVolumeError(false);

      // The rotation: what is done, what is next, what is owed. Done,
      // scheduled (rotation workouts still to come) and Flex per muscle add up
      // to the weekly target.
      const routine = routines.find(r => r.isActive);
      const healthTargets = settings.healthTargets ?? DEFAULT_HEALTH_TARGETS;
      const thisWeek = routine ? buildWeek({ routine, templates, workouts, sets, exercises, settings, now }) : null;
      setWeek(thisWeek);
      setWeekRows(
        thisWeekRows({
          volume: muscleGroups,
          plan: thisWeek ? remainingPlan(thisWeek.state) : [],
          exercises,
          focusMuscleGroups: healthTargets.focusGroups.filter(f => !f.exerciseNameIncludes?.trim()).map(f => f.muscleGroup as string),
        }),
      );
      setFlexInputs(routine ? { routine, templates, workouts, sets, exercises, volume: muscleGroups, settings } : null);
      setFlexLocations(locations.filter(l => l.id !== TRAVEL_LOCATION_ID));
      setFlexLocation(prev => prev ?? savedFlexLocation ?? locationId ?? undefined);
      setFlexEdits(edits);

      // A log of what happened to the plan: swapped, or asked for and not done.
      // No routine is passed: rotation workouts have no day to miss, and what
      // a week left undone is the owed list on the Flex card.
      setChanges(routineChanges({ workouts, sets, exercises, swaps, templates, weekStartDay: settings.weekStartDay, now, locations }));

      const ignored = new Set(swapDismissals);
      setRecurringSwaps(
        findRecurringSwaps(swaps, exercises, settings.weekStartDay).filter(s => !ignored.has(s.key)),
      );

      // Where each lift stands against the strength standards, and what the
      // next level costs. Compared with the first four weeks of training, so a
      // level earned since then can be called out.
      if (bodyWeightLbs) {
        const cutoff = getStartSnapshotCutoff(workouts);
        // Lifts still in the rotation only: a deadlift last pulled in 2025 has
        // a level, but it is not where Tyler stands today.
        const activeSince = strengthActiveSince(now);
        const levelsNow = calculateAllMuscleStrengthLevels(exercises, sets, workouts, bodyWeightLbs, { activeSince });
        const levelsAtStart = cutoff
          ? calculateAllMuscleStrengthLevels(exercises, sets, workouts, bodyWeightLbs, { beforeDate: cutoff })
          : null;
        setStrength(strengthHighlights(levelsNow, levelsAtStart));
      }
    } catch (e) {
      console.error('[HealthDashboard] Training load error:', e);
      setVolumeError(true);
    }
    // Body weight decides the strength levels, so a fresh weigh-in re-reads them.
  }, [bodyWeightLbs]);

  const loadHealth = useCallback(async () => {
    const at = new Date();
    setNow(at);
    await Promise.all([
      loadNutrition(at).then(setNutrition),
      loadSleep(at).then(setSleep),
      loadReminders()
        .catch(() => getLocalReminders())
        .then(setReminders),
    ]);
  }, []);

  const syncHealthKit = useCallback(
    async (force: boolean) => {
      await Promise.all([
        syncNutritionFromHealthKit(force, new Date(), FOCUS_SYNC_INTERVAL_MS).catch(e => console.log('Nutrition sync failed:', e)),
        syncSleepFromHealthKit(force).catch(e => console.log('Sleep sync failed:', e)),
        importHealthKitBodyWeights({ force })
          .then(r => (r.imported > 0 ? refreshBodyMeasurements() : undefined))
          .catch(e => console.log('Body weight import failed:', e)),
      ]);
    },
    [refreshBodyMeasurements],
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;
      loadTraining();
      // Show what is already synced, then refresh from Apple Health if it is due.
      loadHealth()
        .then(() => syncHealthKit(false))
        .then(() => (active ? loadHealth() : undefined));
      return () => {
        active = false;
      };
    }, [loadTraining, loadHealth, syncHealthKit]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await syncHealthKit(true);
    await Promise.all([loadTraining(), loadHealth()]);
    setRefreshing(false);
  }, [syncHealthKit, loadTraining, loadHealth]);

  // "Do this every week" -> rewrite the templates, and stop treating the
  // original as work still owed.
  const handleMakeSwapPermanent = useCallback(
    async (swap: RecurringSwap) => {
      setRecurringSwaps(prev => prev?.filter(s => s.key !== swap.key) ?? prev);
      try {
        const changed = await replaceExerciseInTemplates(swap.originalExerciseId, swap.currentExerciseId);
        await dismissSwapPromotion(swap.key);
        await refreshTemplates();
        const templates = await getTemplates();
        for (const template of templates.filter(t => changed.includes(t.id))) {
          syncTemplate(template).catch(e => console.log('Template sync error:', e));
        }
        Alert.alert(
          'Template updated',
          changed.length > 0
            ? `${swap.currentName} replaces ${swap.originalName} in ${changed.length} template${changed.length === 1 ? '' : 's'}.`
            : `${swap.originalName} was not in any template, so nothing needed changing.`,
        );
        await loadTraining();
      } catch (e) {
        console.error('[HealthDashboard] Make swap permanent error:', e);
        Alert.alert('Error', 'Could not update the template.');
      }
    },
    [refreshTemplates, loadTraining],
  );

  const handleDismissSwap = useCallback(async (swap: RecurringSwap) => {
    setRecurringSwaps(prev => prev?.filter(s => s.key !== swap.key) ?? prev);
    await dismissSwapPromotion(swap.key).catch(e => console.error('[HealthDashboard] Dismiss swap error:', e));
  }, []);

  const flex = useMemo(() => {
    if (!week || !flexInputs) return null;
    const edits = editsForWeek(flexEdits, flexWeekKey(weekStartDay));
    return buildFlex({ week, ...flexInputs, locationId: flexLocation, removed: edits.removed, added: edits.added });
  }, [week, flexInputs, flexLocation, flexEdits, weekStartDay]);
  const flexAddable = useMemo(() => {
    if (!flexInputs) return [];
    return flexInputs.exercises.filter(e => !e.defaultWarmup).sort((a, b) => a.name.localeCompare(b.name));
  }, [flexInputs]);

  // Start a rotation workout: Next up by default, or whichever was tapped.
  const handleStartSlot = useCallback(
    async (templateId: string, locationId?: string) => {
      try {
        const workoutId = await startWorkout(templateId, undefined, locationId);
        if (workoutId) navigation.navigate('MainTabs', { screen: 'Train' });
      } catch (e) {
        console.error('[HealthDashboard] Start rotation workout error:', e);
        Alert.alert('Error', 'Could not start the workout.');
      }
    },
    [startWorkout, navigation],
  );

  const handleFlexLocation = useCallback((locationId: string) => {
    setFlexLocation(locationId);
    setFlexLocationId(locationId).catch(e => console.error('[HealthDashboard] Save Flex gym error:', e));
  }, []);

  const handleFlexEdit = useCallback(
    (exerciseId: string, kind: 'remove' | 'add') => {
      const week = flexWeekKey(weekStartDay);
      setFlexEdits(prev => {
        const next = kind === 'remove' ? withRemoved(prev, week, exerciseId) : withAdded(prev, week, exerciseId);
        saveFlexEdits(next).catch(e => console.error('[HealthDashboard] Save Flex edit error:', e));
        return next;
      });
    },
    [weekStartDay],
  );

  // One tap: a workout holding the Flex list, at the gym picked on the card.
  const handleStartFlex = useCallback(async () => {
    const ids = flex?.items.map(i => i.exerciseId) ?? [];
    if (ids.length === 0) return;
    try {
      // Run against the Flex template, so the session reads as Flex in the
      // rotation; the exercise list is the plan, not the template.
      // Returns null if the user chose to keep an in-progress workout.
      const workoutId = await startWorkout(week?.rotation.flexTemplateId ?? undefined, ids, flexLocation);
      if (workoutId) navigation.navigate('MainTabs', { screen: 'Train' });
    } catch (e) {
      console.error('[HealthDashboard] Start Flex workout error:', e);
      Alert.alert('Error', 'Could not start the workout.');
    }
  }, [flex, week, flexLocation, startWorkout, navigation]);

  const handleStartWorkout = () => {
    if (isWorkoutActive) navigation.navigate('MainTabs', { screen: 'Train' });
    else navigation.navigate('StartWorkout');
  };

  const today = nutrition?.today ?? null;
  const sodium = useMemo(() => sodiumTile(today, targets, now), [today, targets, now]);
  const calcium = useMemo(() => calciumTile(today, nutrition?.latestLogged ?? null, targets), [today, nutrition, targets]);
  const protein = useMemo(() => proteinTile(today, targets), [today, targets]);
  const calories = useMemo(() => caloriesTile(today, targets), [today, targets]);
  const fat = useMemo(() => fatTile(today, targets, now), [today, targets, now]);
  const carbs = useMemo(() => carbsTile(today, targets), [today, targets]);
  const todayChangedAt = nutrition?.todayChangedAt ?? null;
  const logging = useMemo(() => loggingTile(today, targets, now, todayChangedAt), [today, targets, now, todayChangedAt]);
  // The verdict is for the newest day that is finished, never for today.
  const lastComplete = useMemo(() => {
    const todayKey = format(now, 'yyyy-MM-dd');
    return nutrition?.recent.find(r => r.date < todayKey) ?? null;
  }, [nutrition, now]);
  const verdict = useMemo(() => dayVerdict(lastComplete, targets, format(now, 'yyyy-MM-dd')), [lastComplete, targets, now]);
  const volumeView = useMemo(
    () => (volume ? weeklyVolumeView(volume, targets, now, weekStartDay) : null),
    [volume, targets, now, weekStartDay],
  );
  const weight = useMemo(() => bodyWeightTile(bodyMeasurements, targets, now), [bodyMeasurements, targets, now]);
  const sleepState = useMemo(() => (sleep ? sleepTile(sleep, targets) : null), [sleep, targets]);
  const reminderViews = useMemo(() => (reminders ? openReminders(reminders, now) : null), [reminders, now]);

  const openNutrition = (focus?: 'calcium') => navigation.navigate('NutritionToday', focus ? { focus } : undefined);
  const openAnalytics = () => {
    requestProgressTab('analytics');
    navigation.navigate('MainTabs', { screen: 'Progress' });
  };
  const weekStart = format(startOfWeek(now, { weekStartsOn: weekStartDay === 'monday' ? 1 : 0 }), 'yyyy-MM-dd');

  const handleToggleDone = useCallback(async (id: string) => {
    setReminders(prev => prev?.map(r => (r.id === id ? { ...r, doneAt: new Date().toISOString() } : r)) ?? prev);
    await setReminderDone(id, true);
    setReminders(await getLocalReminders());
  }, []);

  const syncedLabel = nutrition?.syncedAt ? `Synced ${format(new Date(nutrition.syncedAt), 'h:mm a')}` : nutrition ? 'Not synced yet' : '';

  return (
    <SafeAreaView style={commonStyles.safeArea} edges={['top']}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.content, { paddingBottom: spacing.xxxl + START_BUTTON_HEIGHT + workoutBarPadding }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} />}
      >
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Today</Text>
            <Text style={styles.date}>{format(now, 'EEEE, MMM d')}</Text>
          </View>
          <View style={styles.headerActions}>
            <TouchableOpacity
              onPress={() => navigation.navigate('TrainingOverview')}
              style={styles.headerButton}
              accessibilityLabel="Training and goals"
            >
              <Ionicons name="barbell-outline" size={22} color={colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => navigation.navigate('HealthTargets')}
              style={styles.headerButton}
              accessibilityLabel="Health targets"
            >
              <Ionicons name="options-outline" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Tier 1: today's guardrails */}
        <View style={styles.tierHeader}>
          <Text style={styles.tierTitle}>Today</Text>
          <Text style={styles.tierMeta}>{syncedLabel}</Text>
        </View>
        <View style={styles.tileRow}>
          <SodiumTileView state={sodium} onPress={() => openNutrition()} />
          <CalciumTileView state={calcium} onPress={() => openNutrition(calcium.kind === 'notSyncing' ? 'calcium' : undefined)} />
        </View>
        <View style={styles.tileRow}>
          <ProteinTileView state={protein} onPress={() => openNutrition()} />
          <CaloriesTileView state={calories} onPress={() => openNutrition()} />
        </View>
        <View style={styles.tileRow}>
          <FatTileView state={fat} onPress={() => openNutrition()} />
          <CarbsTileView state={carbs} onPress={() => openNutrition()} />
        </View>
        <View style={styles.tileRow}>
          <LoggingTileView state={logging} onPress={() => openNutrition()} />
          <View style={styles.half} />
        </View>
        <DayVerdictCard
          state={verdict}
          label={lastComplete ? `Verdict — ${format(parseISO(lastComplete.date), 'EEE, MMM d')}` : undefined}
          onPress={() => openNutrition()}
        />

        {/* Tier 2: this week */}
        <View style={styles.tierHeader}>
          <Text style={styles.tierTitle}>This week</Text>
        </View>
        {week && (
          <NextUpCard
            state={week.state}
            onStart={slot => {
              const template = flexInputs?.templates.find(t => t.id === slot.slot.templateId);
              if (template) handleStartSlot(template.id, template.locationId);
            }}
            // Look first: the workout's exercises, with its own Start button.
            onPreview={slot => {
              const templateId = slot.template?.id ?? slot.slot.templateId;
              navigation.navigate('TemplateDetail', { templateId });
            }}
          />
        )}
        {volumeView?.deload && <DeloadBanner />}
        <ThisWeekCard
          rows={weekRows}
          error={volumeError}
          deload={volumeView?.deload}
          onRowPress={muscleGroup => navigation.navigate('MuscleGroupDetail', { muscleGroup, weekStart })}
        />
        {flex && (
          <View style={styles.catchUp}>
            <Text style={styles.catchUpTitle}>Flex</Text>
            <FlexCard
              plan={flex}
              locations={flexLocations}
              locationId={flexLocation}
              addable={flexAddable}
              onChangeLocation={handleFlexLocation}
              onRemove={id => handleFlexEdit(id, 'remove')}
              onAdd={id => handleFlexEdit(id, 'add')}
              onPressExercise={exerciseId => navigation.navigate('ExerciseHistory', { exerciseId })}
              onStart={handleStartFlex}
              onOpenSettings={() => navigation.navigate('FlexSettings')}
            />
          </View>
        )}
        {recurringSwaps && recurringSwaps.length > 0 && (
          <View style={styles.catchUp}>
            <Text style={styles.catchUpTitle}>This swap keeps happening</Text>
            <RecurringSwapCard
              items={recurringSwaps}
              onMakePermanent={handleMakeSwapPermanent}
              onDismiss={handleDismissSwap}
            />
          </View>
        )}
        <View style={styles.tileRow}>
          <BodyWeightTileView state={weight} onPress={openAnalytics} />
          {sleepState ? (
            <SleepTileView state={sleepState} onPress={() => navigation.navigate('HealthKitData')} />
          ) : (
            <View style={styles.half} />
          )}
        </View>

        {strength && strength.length > 0 && (
          <View style={styles.catchUp}>
            <Text style={styles.catchUpTitle}>Strength</Text>
            <StrengthProgressCard items={strength} onPress={openAnalytics} />
          </View>
        )}

        <InsightsCard />

        <GoalsCard />

        {/* Tier 3: medical layer */}
        <View style={styles.tierHeader}>
          <Text style={styles.tierTitle}>Medical</Text>
        </View>
        <RemindersCard items={reminderViews} onToggleDone={handleToggleDone} onManage={() => navigation.navigate('HealthReminders')} />

        {changes && changes.length > 0 && (
          <View style={styles.catchUp}>
            <Text style={styles.catchUpTitle}>Changed this week ({changes.length})</Text>
            <RoutineChangesCard
              items={changes}
              onPressExercise={exerciseId => navigation.navigate('ExerciseHistory', { exerciseId })}
            />
          </View>
        )}

        <TouchableOpacity activeOpacity={0.7} onPress={() => navigation.navigate('TrainingOverview')} style={styles.trainingLink}>
          <Card style={styles.trainingCard}>
            <View style={styles.trainingText}>
              <Text style={styles.trainingTitle}>Training & goals</Text>
              <Text style={styles.trainingSubtitle}>Rings, streaks, today’s plan, supplements</Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Card>
        </TouchableOpacity>
      </ScrollView>

      <View style={[styles.buttonContainer, { bottom: workoutBarPadding }]}>
        <Button
          title={isWorkoutActive ? 'Continue Workout' : 'Start Workout'}
          onPress={handleStartWorkout}
          size="large"
          fullWidth
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: spacing.base,
    paddingTop: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  title: {
    fontSize: typography.size.xxxl,
    fontWeight: typography.weight.bold,
    color: colors.text,
  },
  date: {
    fontSize: typography.size.base,
    color: colors.textSecondary,
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  headerButton: {
    padding: spacing.sm,
  },
  tierHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  tierTitle: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.semibold,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  tierMeta: {
    fontSize: typography.size.xs,
    color: colors.textTertiary,
  },
  tileRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  half: {
    flex: 1,
  },
  catchUp: {
    marginBottom: spacing.md,
  },
  catchUpTitle: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.semibold,
    color: colors.text,
    marginBottom: spacing.sm,
  },
  trainingLink: {
    marginTop: spacing.xl,
  },
  trainingCard: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  trainingText: {
    flex: 1,
  },
  trainingTitle: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.semibold,
    color: colors.text,
  },
  trainingSubtitle: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
    marginTop: 2,
  },
  chevron: {
    fontSize: typography.size.lg,
    color: colors.textTertiary,
  },
  buttonContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    padding: spacing.base,
    backgroundColor: colors.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator,
  },
});

export default HealthDashboardScreen;
