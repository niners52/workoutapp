-- An open workout with no sets was opened, not done (a look at the day before
-- the gym, a stray tap). close_stale_workouts() used to close those with
-- completed_at = started_at, which turned them into "finished" workouts with
-- nothing in them. Now it deletes them instead. The 12-hour wait (vs 3 hours
-- for sessions with sets) leaves room for a session someone really did start
-- and has not logged into yet; the app drops these itself on cancel, too.

CREATE OR REPLACE FUNCTION public.close_stale_workouts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE n integer;
BEGIN
  -- Open sessions whose last set is older than 3 hours end at that set.
  UPDATE public.workouts w
     SET completed_at = s.last_logged
    FROM (SELECT workout_id, max(logged_at) AS last_logged
            FROM public.workout_sets GROUP BY workout_id) s
   WHERE s.workout_id = w.id
     AND w.completed_at IS NULL
     AND s.last_logged < now() - interval '3 hours';
  GET DIAGNOSTICS n = ROW_COUNT;

  -- Open sessions with no sets at all, started more than 12 hours ago.
  DELETE FROM public.workouts w
   WHERE w.completed_at IS NULL
     AND w.started_at < now() - interval '12 hours'
     AND NOT EXISTS (SELECT 1 FROM public.workout_sets s WHERE s.workout_id = w.id)
     AND NOT EXISTS (SELECT 1 FROM public.workout_hr_zones z WHERE z.workout_id = w.id);
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.close_stale_workouts() FROM PUBLIC;
