import { Routes, Route, Navigate } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import ResetPasswordPage from "./pages/ResetPasswordPage.jsx";
import DashboardPage from "./pages/DashboardPage.jsx";
import EvaluatePage from "./pages/EvaluatePage.jsx";
import ScoresPage from "./pages/ScoresPage.jsx";
import TeamPage from "./pages/TeamPage.jsx";
import CompliancePage from "./pages/CompliancePage.jsx";
import AnalyticsPage from "./pages/AnalyticsPage.jsx";
import HallOfRecognitionPage from "./pages/HallOfRecognitionPage.jsx";
import RaiseConcernPage from "./pages/RaiseConcernPage.jsx";
import AdminGrievancesPage from "./pages/AdminGrievancesPage.jsx";
import AdminBroadcastPage from "./pages/AdminBroadcastPage.jsx";
import AdminPage from "./pages/AdminPage.jsx";
import DataQualityPage from "./pages/DataQualityPage.jsx";
import GenerateReportPage from "./pages/GenerateReportPage.jsx";

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />

      <Route
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/evaluate" element={<EvaluatePage />} />
        <Route path="/scores" element={<ScoresPage />} />
        <Route
          path="/team"
          element={
            <ProtectedRoute roles={["group_anchor", "casu_anchor", "casu_lead", "project_lead", "admin"]}>
              <TeamPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/compliance"
          element={
            <ProtectedRoute roles={["casu_lead", "project_lead", "admin"]}>
              <CompliancePage />
            </ProtectedRoute>
          }
        />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/hall-of-recognition" element={<HallOfRecognitionPage />} />
        <Route
          path="/concerns"
          element={
            <ProtectedRoute roles={["profiler", "group_anchor", "casu_anchor", "casu_lead", "project_lead"]}>
              <RaiseConcernPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin"
          element={
            <ProtectedRoute roles={["admin"]}>
              <AdminPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/grievances"
          element={
            <ProtectedRoute roles={["admin"]}>
              <AdminGrievancesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/broadcast"
          element={
            <ProtectedRoute roles={["admin"]}>
              <AdminBroadcastPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/data-quality"
          element={
            // Broad gate here (same pattern as /compliance) — the finer
            // "has this Project Lead/CASU Lead actually been granted
            // access" check happens inside the page via the API's 403,
            // since it depends on a per-user flag, not just role.
            <ProtectedRoute roles={["admin", "casu_lead", "project_lead"]}>
              <DataQualityPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/reports/generate"
          element={
            <ProtectedRoute roles={["admin"]}>
              <GenerateReportPage />
            </ProtectedRoute>
          }
        />
      </Route>

      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
