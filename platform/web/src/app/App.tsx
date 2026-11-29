import { Navigate, Route, Routes } from 'react-router-dom';
import { DevSignIn } from '../pages/DevSignIn';
import { DraftPreview } from '../pages/DraftPreview';
import { DraftsIndex } from '../pages/DraftsIndex';
import { StudyCollection, StudyCollections } from '../pages/StudyCollections';
import { LessonLibrary } from '../pages/LessonLibrary';
import { LessonPage } from '../pages/LessonPage';
import { MembersPage } from '../pages/MembersPage';
import { BadgesPage } from '../pages/BadgesPage';
import { CommunityPage } from '../pages/CommunityPage';
import { NoAcademyPage, SignedOut } from '../pages/SignedOutPage';
import { UnavailablePage } from '../pages/UnavailablePage';
import { AuthoringHome, AuthoringLayout } from '../pages/authoring/AuthoringLayout';
import { CollectionPage, NewCollectionPage } from '../pages/authoring/CollectionPages';
import { GroupPage } from '../pages/authoring/GroupPage';
import { LessonDetailPage } from '../pages/authoring/LessonDetailPage';
import { LessonUploadPage } from '../pages/authoring/LessonUploadPage';
import { StudioIndexPage, StudioLessonPage } from '../pages/authoring/StudioPages';
import { PackageUploadPage } from '../pages/authoring/PackageUploadPage';
import { GroupReportPage, LearnerReportPage, ReportsIndexPage } from '../pages/reports/ReportsPages';
import { AcademyShell } from './AcademyShell';
import { useApp } from './AppContext';

function RootRedirect() {
  const { session } = useApp();
  if (session.status === 'loading') return <div className="em-app" aria-busy="true" />;
  if (session.status === 'ok' && session.academies.length > 0) {
    return <Navigate to={`/a/${encodeURIComponent(session.academies[0].slug)}`} replace />;
  }
  if (session.status === 'signed-out') return <SignedOut />;
  if (session.status === 'ok') return <NoAcademyPage />;
  return <div className="em-app"><UnavailablePage homeHref="/" /></div>;
}

export function App() {
  return (
    <Routes>
      {import.meta.env.DEV && <Route path="/dev/sign-in" element={<div className="em-app"><DevSignIn /></div>} />}
      <Route path="/" element={<RootRedirect />} />
      <Route path="/a/:academy" element={<AcademyShell />}>
        <Route index element={<LessonLibrary />} />
        <Route path="playlists" element={<StudyCollections />} />
        <Route path="collections" element={<Navigate to="../playlists" replace />} />
        <Route path="courses/:course" element={<StudyCollection kind="course" />} />
        <Route path="playlists/:course" element={<StudyCollection kind="playlist" />} />
        <Route path="courses/:course/lessons/:lesson" element={<LessonPage key="course" />} />
        <Route path="playlists/:course/lessons/:lesson" element={<LessonPage key="playlist" kind="playlist" />} />
        <Route path="admin/drafts" element={<DraftsIndex />} />
        <Route path="admin/drafts/:lesson/:revision" element={<DraftPreview />} />
        <Route path="manage" element={<AuthoringLayout />}>
          <Route index element={<AuthoringHome />} />
          <Route path="packages/new" element={<PackageUploadPage />} />
          <Route path="studio" element={<StudioIndexPage />} />
          <Route path="studio/:id" element={<StudioLessonPage />} />
          <Route path="lessons/new" element={<LessonUploadPage key="new" />} />
          <Route path="lessons/:lesson" element={<LessonDetailPage />} />
          <Route path="lessons/:lesson/upload" element={<LessonUploadPage key="revision" />} />
          <Route path="courses/new" element={<NewCollectionPage key="course" kind="course" />} />
          <Route path="courses/:slug" element={<CollectionPage key="course" kind="course" />} />
          <Route path="playlists/new" element={<NewCollectionPage key="playlist" kind="playlist" />} />
          <Route path="playlists/:slug" element={<CollectionPage key="playlist" kind="playlist" />} />
          <Route path="groups/new" element={<GroupPage key="new" />} />
          <Route path="groups/:id" element={<GroupPage />} />
        </Route>
        <Route path="members" element={<MembersPage />} />
        <Route path="community" element={<CommunityPage />} />
        <Route path="community/new" element={<CommunityPage mode="new" />} />
        <Route path="community/:topic" element={<CommunityPage />} />
        <Route path="badges" element={<BadgesPage />} />
        <Route path="reports" element={<ReportsIndexPage />} />
        <Route path="reports/learners/:id" element={<LearnerReportPage />} />
        <Route path="reports/groups/:id" element={<GroupReportPage />} />
        <Route path="*" element={<UnavailablePage homeHref="." />} />
      </Route>
      <Route path="*" element={<div className="em-app"><UnavailablePage homeHref="/" /></div>} />
    </Routes>
  );
}
