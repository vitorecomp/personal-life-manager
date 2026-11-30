import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  clampPercentage,
  createCourse,
  createCourseLesson,
  createCourseModule,
  createCourseQuiz,
  deleteCourse,
  getCourse,
  importCourseOutline,
  importYoutubePlaylist,
  listCourses,
  listDueSpacedReviews,
  listYoutubePlaylists,
  patchCourseLessonStatus,
  reviewCourseLesson,
  safeFiniteNumber,
  spawnCourseTodo,
  syncYoutubeCourse,
  updateCourse,
  updateCourseLesson,
  type Course,
  type CourseLesson,
  type CourseProvider,
  type CourseStatus,
  type LessonStatus,
  type SpacedReviewAction,
} from '../api';
import { startTimer } from '../../todos';
import { useAppStore } from '../../../shared/store/appStore';

/**
 * State, queries, mutations and action handlers of the Course Tracker page (`/courses`): the
 * catalog filter and selection, the selected course's syllabus, spaced reviews, YouTube import,
 * and the form state of the create-course / YouTube modals and the syllabus workbench.
 */
export function useCoursesData() {
  const queryClient = useQueryClient();
  const setActiveSessionKey = useAppStore((s) => s.setActiveSessionKey);

  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [userSelectedCourseId, setUserSelectedCourseId] = useState<string | null>(null);
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Course Create Modal State
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [courseTitleInput, setCourseTitleInput] = useState('');
  const [courseProviderInput, setCourseProviderInput] = useState<CourseProvider>('coursera');
  const [courseInstructorInput, setCourseInstructorInput] = useState('');
  const [courseStatusInput, setCourseStatusInput] = useState<CourseStatus>('active');
  const [courseEstMinutesInput, setCourseEstMinutesInput] = useState('240');
  const [courseRatingInput, setCourseRatingInput] = useState('5');
  const [courseSourceUrlInput, setCourseSourceUrlInput] = useState('');

  // Bulk Outline Paste State
  const [outlineText, setOutlineText] = useState('');
  const [outlineError, setOutlineError] = useState<string | null>(null);

  // Add Module / Lesson State
  const [newModuleTitle, setNewModuleTitle] = useState('');
  const [newLessonModuleId, setNewLessonModuleId] = useState<string>('');
  const [newLessonTitle, setNewLessonTitle] = useState('');
  const [newLessonDuration, setNewLessonDuration] = useState('25');

  // Lesson Summary Editor State
  const [lessonSummaryDraft, setLessonSummaryDraft] = useState('');

  // YouTube Read-Only Import Modal State
  const [youtubeModalOpen, setYoutubeModalOpen] = useState(false);
  const [manualPlaylistIdInput, setManualPlaylistIdInput] = useState('');
  const [manualPlaylistTitleInput, setManualPlaylistTitleInput] = useState('');

  // Queries
  const { data: courses = [] } = useQuery({
    queryKey: ['courses', 'list'],
    queryFn: async () => {
      try {
        return await listCourses();
      } catch {
        return [];
      }
    },
  });

  const filteredCourses = useMemo(() => {
    if (statusFilter === 'ALL') return courses;
    return courses.filter((c) => c.status === statusFilter);
  }, [courses, statusFilter]);

  const selectedCourseId = useMemo(() => {
    if (userSelectedCourseId && courses.some((c) => c.id === userSelectedCourseId)) {
      return userSelectedCourseId;
    }
    return courses[0]?.id ?? null;
  }, [userSelectedCourseId, courses]);

  const { data: selectedSyllabus } = useQuery({
    queryKey: ['courses', 'detail', selectedCourseId],
    enabled: Boolean(selectedCourseId),
    queryFn: async () => {
      if (!selectedCourseId) return null;
      try {
        return await getCourse(selectedCourseId);
      } catch {
        return null;
      }
    },
  });

  const { data: dueReviews = [] } = useQuery({
    queryKey: ['courses', 'spaced-reviews'],
    queryFn: async () => {
      try {
        return await listDueSpacedReviews();
      } catch {
        return [];
      }
    },
  });

  const { data: youtubeData } = useQuery({
    queryKey: ['courses-youtube', 'playlists', youtubeModalOpen],
    queryFn: async () => {
      try {
        return await listYoutubePlaylists();
      } catch {
        return { db_available: false, playlists: [] };
      }
    },
  });

  // WIP Cap Guardrail Calculation (> 2 active courses or backend wip_exceeded)
  const activeCoursesCount = useMemo(() => {
    const localCount = courses.filter(
      (c) => c.status === 'active' || c.status === 'capstone',
    ).length;
    const serverCount = safeFiniteNumber(selectedSyllabus?.active_courses_count, 0);
    return Math.max(localCount, serverCount);
  }, [courses, selectedSyllabus?.active_courses_count]);

  const isWipExceeded = useMemo(() => {
    return activeCoursesCount > 2 || Boolean(selectedSyllabus?.wip_exceeded);
  }, [activeCoursesCount, selectedSyllabus?.wip_exceeded]);

  const activeLesson = useMemo<CourseLesson | null>(() => {
    const allLessons = selectedSyllabus?.modules.flatMap((m) => m.lessons) ?? [];
    if (activeLessonId) {
      const match = allLessons.find((l) => l.id === activeLessonId);
      if (match) return match;
    }
    return allLessons[0] ?? null;
  }, [selectedSyllabus, activeLessonId]);

  const refreshCoursesQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['courses'] }),
      queryClient.invalidateQueries({ queryKey: ['courses-youtube'] }),
    ]);
  };

  // Mutations
  const createCourseMutation = useMutation({
    mutationFn: createCourse,
    onSuccess: async (created) => {
      setUserSelectedCourseId(created.id);
      await refreshCoursesQueries();
    },
  });

  const updateCourseMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof updateCourse>[1] }) =>
      updateCourse(id, payload),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const deleteCourseMutation = useMutation({
    mutationFn: deleteCourse,
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const importOutlineMutation = useMutation({
    mutationFn: ({ courseId, text }: { courseId: string; text: string }) =>
      importCourseOutline(courseId, text),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const createModuleMutation = useMutation({
    mutationFn: ({ courseId, title }: { courseId: string; title: string }) =>
      createCourseModule(courseId, { title }),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const createLessonMutation = useMutation({
    mutationFn: ({
      moduleId,
      title,
      duration_minutes,
    }: {
      moduleId: string;
      title: string;
      duration_minutes: number;
    }) => createCourseLesson(moduleId, { title, duration_minutes }),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const patchLessonStatusMutation = useMutation({
    mutationFn: ({
      lessonId,
      status,
      key_summary_md,
    }: {
      lessonId: string;
      status: LessonStatus;
      key_summary_md?: string;
    }) => patchCourseLessonStatus(lessonId, status, key_summary_md),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const updateLessonMutation = useMutation({
    mutationFn: ({
      lessonId,
      payload,
    }: {
      lessonId: string;
      payload: Parameters<typeof updateCourseLesson>[1];
    }) => updateCourseLesson(lessonId, payload),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const importYoutubeMutation = useMutation({
    mutationFn: importYoutubePlaylist,
    onSuccess: async (imported) => {
      setUserSelectedCourseId(imported.id);
      await refreshCoursesQueries();
    },
  });

  const syncYoutubeMutation = useMutation({
    mutationFn: syncYoutubeCourse,
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  const spawnTodoMutation = useMutation({
    mutationFn: ({
      courseId,
      title,
      lessonId,
    }: {
      courseId: string;
      title: string;
      lessonId?: string | null;
    }) => spawnCourseTodo(courseId, { title, lesson_id: lessonId }),
  });

  const createQuizMutation = useMutation({
    mutationFn: ({
      courseId,
      lessonId,
      moduleId,
    }: {
      courseId: string;
      lessonId?: string | null;
      moduleId?: string | null;
    }) => createCourseQuiz(courseId, { lesson_id: lessonId, module_id: moduleId }),
  });

  const reviewLessonMutation = useMutation({
    mutationFn: ({
      lessonId,
      action,
      snooze_days,
    }: {
      lessonId: string;
      action: SpacedReviewAction;
      snooze_days?: number;
    }) => reviewCourseLesson(lessonId, { action, snooze_days }),
    onSuccess: async () => {
      await refreshCoursesQueries();
    },
  });

  // Action Handlers
  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const cleanTitle = courseTitleInput.trim();
    if (!cleanTitle) {
      setErrorMessage('Course title must not be empty.');
      return;
    }
    const ratingNum = Math.round(safeFiniteNumber(courseRatingInput, 5));
    if (ratingNum < 1 || ratingNum > 5) {
      setErrorMessage('Course rating must be between 1 and 5.');
      return;
    }

    try {
      const created = await createCourseMutation.mutateAsync({
        title: cleanTitle,
        provider: courseProviderInput,
        instructor: courseInstructorInput.trim(),
        status: courseStatusInput,
        estimated_total_minutes: Math.max(0, Math.round(safeFiniteNumber(courseEstMinutesInput, 180))),
        rating: ratingNum,
        source_url: courseSourceUrlInput.trim() || null,
      });
      setCourseTitleInput('');
      setCourseInstructorInput('');
      setCourseSourceUrlInput('');
      setCreateModalOpen(false);
      setStatusMessage(`Course "${created.title}" created.`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to create course.');
    }
  };

  const handleImportOutline = async (e: React.FormEvent) => {
    e.preventDefault();
    setOutlineError(null);
    setErrorMessage(null);
    if (!selectedCourseId) return;
    const trimmed = outlineText.trim();
    if (!trimmed) {
      setOutlineError('Syllabus outline text cannot be blank.');
      return;
    }
    try {
      await importOutlineMutation.mutateAsync({
        courseId: selectedCourseId,
        text: trimmed,
      });
      setOutlineText('');
      setStatusMessage('Markdown syllabus outline parsed and imported.');
    } catch (err: any) {
      setOutlineError(err?.message || 'Failed to import syllabus outline.');
    }
  };

  const handleStartStudyTimer = async (courseId: string, lessonId?: string | null) => {
    setErrorMessage(null);
    try {
      await startTimer({
        course_id: courseId,
        lesson_id: lessonId ?? null,
        category: 'learning',
        timer_mode: 'pomodoro_25_5',
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('hermes:timer-updated'));
      }
      await queryClient.invalidateQueries({ queryKey: ['time-timer'] });
      setStatusMessage('Study Focus Timer started (25m Pomodoro).');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to start study timer.');
    }
  };

  const handleSpawnLabTodo = async (course: Course, lesson?: CourseLesson | null) => {
    setErrorMessage(null);
    const todoTitle = lesson
      ? `Lab Exercise: ${lesson.title} (${course.title})`
      : `Course Lab: ${course.title}`;
    try {
      await spawnTodoMutation.mutateAsync({
        courseId: course.id,
        title: todoTitle,
        lessonId: lesson?.id ?? null,
      });
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      setStatusMessage(`Spawned Lab Todo: "${todoTitle}".`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to spawn lab todo.');
    }
  };

  const handleQuizInHermes = async (
    courseId: string,
    lessonId?: string | null,
    moduleId?: string | null,
  ) => {
    setErrorMessage(null);
    try {
      const res = await createQuizMutation.mutateAsync({
        courseId,
        lessonId,
        moduleId,
      });
      setActiveSessionKey(res.session_key);
      if (typeof window !== 'undefined') {
        const targetUrl = `/hermes?session=${encodeURIComponent(res.session_key)}`;
        try {
          window.history.pushState(null, '', targetUrl);
          window.dispatchEvent(new PopStateEvent('popstate'));
        } catch {
          // Ignore navigation errors in headless test environments
        }
      }
      setStatusMessage(`Launched Socratic Quiz session ${res.session_key} in Hermes.`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to launch Socratic Quiz session.');
    }
  };

  const handleImportYoutubePlaylist = async (playlistId: string, titleOverride?: string) => {
    const cleanId = playlistId.trim();
    if (!cleanId) return;
    setErrorMessage(null);
    try {
      const imported = await importYoutubeMutation.mutateAsync({
        playlist_id: cleanId,
        title_override: titleOverride?.trim() || undefined,
      });
      setYoutubeModalOpen(false);
      setManualPlaylistIdInput('');
      setManualPlaylistTitleInput('');
      setStatusMessage(`Imported YouTube playlist "${imported.title}".`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to import YouTube playlist.');
    }
  };

  const handleSyncYoutubeCourse = async (courseId: string) => {
    setErrorMessage(null);
    try {
      const synced = await syncYoutubeMutation.mutateAsync(courseId);
      setStatusMessage(`Synchronized YouTube notes & lessons for "${synced.title}".`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to synchronize YouTube playlist.');
    }
  };

  const handleReviewAction = async (
    lessonId: string,
    action: SpacedReviewAction,
    snoozeDays?: number,
  ) => {
    setErrorMessage(null);
    try {
      await reviewLessonMutation.mutateAsync({
        lessonId,
        action,
        snooze_days: snoozeDays,
      });
      setStatusMessage(`Spaced review updated (${action.toUpperCase()}).`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to record spaced review.');
    }
  };

  const overallProgressPct = useMemo(() => {
    if (courses.length === 0) return 0;
    const sum = courses.reduce((acc, c) => acc + clampPercentage(c.progress_pct_num, 0), 0);
    return clampPercentage(sum / courses.length, 0);
  }, [courses]);

  return {
    statusFilter,
    setStatusFilter,
    userSelectedCourseId,
    setUserSelectedCourseId,
    activeLessonId,
    setActiveLessonId,
    statusMessage,
    setStatusMessage,
    errorMessage,
    setErrorMessage,
    createModalOpen,
    setCreateModalOpen,
    courseTitleInput,
    setCourseTitleInput,
    courseProviderInput,
    setCourseProviderInput,
    courseInstructorInput,
    setCourseInstructorInput,
    courseStatusInput,
    setCourseStatusInput,
    courseEstMinutesInput,
    setCourseEstMinutesInput,
    courseRatingInput,
    setCourseRatingInput,
    courseSourceUrlInput,
    setCourseSourceUrlInput,
    outlineText,
    setOutlineText,
    outlineError,
    setOutlineError,
    newModuleTitle,
    setNewModuleTitle,
    newLessonModuleId,
    setNewLessonModuleId,
    newLessonTitle,
    setNewLessonTitle,
    newLessonDuration,
    setNewLessonDuration,
    lessonSummaryDraft,
    setLessonSummaryDraft,
    youtubeModalOpen,
    setYoutubeModalOpen,
    manualPlaylistIdInput,
    setManualPlaylistIdInput,
    manualPlaylistTitleInput,
    setManualPlaylistTitleInput,
    courses,
    filteredCourses,
    selectedCourseId,
    selectedSyllabus,
    dueReviews,
    youtubeData,
    activeCoursesCount,
    isWipExceeded,
    activeLesson,
    refreshCoursesQueries,
    createCourseMutation,
    updateCourseMutation,
    deleteCourseMutation,
    importOutlineMutation,
    createModuleMutation,
    createLessonMutation,
    patchLessonStatusMutation,
    updateLessonMutation,
    importYoutubeMutation,
    syncYoutubeMutation,
    spawnTodoMutation,
    createQuizMutation,
    reviewLessonMutation,
    handleCreateCourse,
    handleImportOutline,
    handleStartStudyTimer,
    handleSpawnLabTodo,
    handleQuizInHermes,
    handleImportYoutubePlaylist,
    handleSyncYoutubeCourse,
    handleReviewAction,
    overallProgressPct,
  };
}

export type CoursesData = ReturnType<typeof useCoursesData>;
