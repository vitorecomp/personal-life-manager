//! Ports: how code of one domain uses another domain.
//!
//! Each port is an enum over the two ways to reach the owner of a domain:
//! `InProcess` (the domain's code runs in this process: the monolith, or the owning service
//! itself) and `Http` (the owning service, through its existing REST routes or its `/internal/*`
//! endpoints, with the service token). Which one applies comes from [`Remotes`]: the monolith has
//! no remotes, a split service has a [`ServiceClient`] for every other service. Enum dispatch, no
//! trait objects. The DTOs on both sides are the `hermes-domain` types the REST routes already use.
//!
//! Reads that only `SELECT` may stay direct queries (every service role can read every table);
//! the ports exist for writes, for reads that write as a side effect (goal reads recompute
//! rollups), and for reads that need files only the owner mounts (the crawler database).

use std::{collections::HashMap, sync::Arc};

use hermes_domain::{
    courses::{Course, SpacedReviewDueItem},
    error::ApiError,
    finance::AllocationResponse,
    goals::GoalWithDetails,
    internal::{McpDomainToolRequest, McpDomainToolResponse, UndoRequest},
    routines::{RoutineAnalyticsResponse, RoutineStackWithItems},
    servers::ServerSummaryResponse,
    todos::{ActiveTimerResponse, CreateTaskRequest, Task, TaskListFilter},
};
use hermes_kit::{Service, ServiceClient, ServiceToken};

use crate::LifeOpsService;

/// The services this process reaches over HTTP (none in the monolith).
#[derive(Clone, Default)]
pub struct Remotes {
    clients: Arc<HashMap<Service, ServiceClient>>,
}

impl Remotes {
    /// Every service except `own`, at `Service::internal_url()`.
    pub fn for_service(own: Service, token: ServiceToken, http: reqwest::Client) -> Self {
        Self::from_clients(
            Service::ALL
                .into_iter()
                .filter(|s| *s != own)
                .map(|s| ServiceClient::for_service(s, token.clone(), http.clone())),
        )
    }

    pub fn from_clients(clients: impl IntoIterator<Item = ServiceClient>) -> Self {
        Self {
            clients: Arc::new(clients.into_iter().map(|c| (c.service(), c)).collect()),
        }
    }

    pub fn get(&self, service: Service) -> Option<&ServiceClient> {
        self.clients.get(&service)
    }

    pub fn is_empty(&self) -> bool {
        self.clients.is_empty()
    }
}

/// Where a domain's code runs for this process.
#[derive(Clone, Copy)]
pub enum Port<'a> {
    InProcess(&'a LifeOpsService),
    Http(&'a ServiceClient),
}

impl LifeOpsService {
    /// The port to `service`'s domain.
    pub fn port(&self, service: Service) -> Port<'_> {
        match self.remotes.get(service) {
            Some(client) => Port::Http(client),
            None => Port::InProcess(self),
        }
    }

    /// Whether `service`'s code runs in this process.
    pub fn runs_in_process(&self, service: Service) -> bool {
        self.remotes.get(service).is_none()
    }

    pub fn todos(&self) -> TodosPort<'_> {
        TodosPort(self.port(Service::Todos))
    }
    pub fn goals(&self) -> GoalsPort<'_> {
        GoalsPort(self.port(Service::Goals))
    }
    pub fn routines(&self) -> RoutinesPort<'_> {
        RoutinesPort(self.port(Service::Routines))
    }
    pub fn courses(&self) -> CoursesPort<'_> {
        CoursesPort(self.port(Service::Courses))
    }
    pub fn finance(&self) -> FinancePort<'_> {
        FinancePort(self.port(Service::Finance))
    }
    pub fn servers(&self) -> ServersPort<'_> {
        ServersPort(self.port(Service::Servers))
    }
    /// MCP tools and undo of the domain `service` owns.
    pub fn domain(&self, service: Service) -> DomainPort<'_> {
        DomainPort(self.port(service))
    }
}

/// todos: tasks and the focus timer.
pub struct TodosPort<'a>(pub Port<'a>);

impl TodosPort<'_> {
    /// `POST /api/tasks`.
    pub async fn create_task(&self, req: CreateTaskRequest) -> Result<Task, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.create_task(req).await,
            Port::Http(client) => client.post("/api/tasks", &req).await,
        }
    }

    /// `GET /api/tasks` (default filter).
    pub async fn list_tasks(&self) -> Result<Vec<Task>, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.list_tasks(TaskListFilter::default()).await,
            Port::Http(client) => client.get("/api/tasks").await,
        }
    }

    /// `GET /api/timer/active`.
    pub async fn get_active_timer(&self) -> Result<ActiveTimerResponse, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.get_active_timer().await,
            Port::Http(client) => client.get("/api/timer/active").await,
        }
    }
}

/// goals: reads recompute rollups (and may write), so other domains read goals through here.
pub struct GoalsPort<'a>(pub Port<'a>);

impl GoalsPort<'_> {
    /// `GET /api/goals` (every year, pillar and status).
    pub async fn list_goals(&self) -> Result<Vec<GoalWithDetails>, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.list_goals(None, None, None).await,
            Port::Http(client) => client.get("/api/goals").await,
        }
    }

    /// `GET /api/goals/pace-drift` (current year).
    pub async fn pace_drift(&self) -> Result<Vec<GoalWithDetails>, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.get_goals_pace_drift(None).await,
            Port::Http(client) => client.get("/api/goals/pace-drift").await,
        }
    }
}

/// routines.
pub struct RoutinesPort<'a>(pub Port<'a>);

impl RoutinesPort<'_> {
    /// `GET /api/routines` (every profile, today).
    pub async fn list_routines(&self) -> Result<Vec<RoutineStackWithItems>, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.list_routines(None, None).await,
            Port::Http(client) => client.get("/api/routines").await,
        }
    }

    /// `GET /api/routines/analytics`.
    pub async fn analytics(&self) -> Result<RoutineAnalyticsResponse, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.get_routines_analytics().await,
            Port::Http(client) => client.get("/api/routines/analytics").await,
        }
    }
}

/// courses.
pub struct CoursesPort<'a>(pub Port<'a>);

impl CoursesPort<'_> {
    /// `GET /api/courses`.
    pub async fn list_courses(&self) -> Result<Vec<Course>, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.list_courses(None, None, None).await,
            Port::Http(client) => client.get("/api/courses").await,
        }
    }

    /// `GET /api/courses/reviews/due`.
    pub async fn due_reviews(&self) -> Result<Vec<SpacedReviewDueItem>, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.list_due_spaced_reviews().await,
            Port::Http(client) => client.get("/api/courses/reviews/due").await,
        }
    }
}

/// finance.
pub struct FinancePort<'a>(pub Port<'a>);

impl FinancePort<'_> {
    /// `GET /api/finance/allocation` (BRL base, no new contribution).
    pub async fn allocation(&self) -> Result<AllocationResponse, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.get_portfolio_allocation(None, None).await,
            Port::Http(client) => client.get("/api/finance/allocation").await,
        }
    }
}

/// servers.
pub struct ServersPort<'a>(pub Port<'a>);

impl ServersPort<'_> {
    /// `GET /api/servers/summary`.
    pub async fn summary(&self) -> Result<ServerSummaryResponse, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.get_servers_summary().await,
            Port::Http(client) => client.get("/api/servers/summary").await,
        }
    }
}

/// The MCP tools and undo actions of one domain (the owner runs them: `/internal/mcp/tools`,
/// `/internal/undo`).
pub struct DomainPort<'a>(pub Port<'a>);

impl DomainPort<'_> {
    pub async fn run_mcp_tool(
        &self,
        req: McpDomainToolRequest,
    ) -> Result<McpDomainToolResponse, ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.run_mcp_domain_tool(req).await,
            Port::Http(client) => client.post("/internal/mcp/tools", &req).await,
        }
    }

    pub async fn apply_undo(&self, req: UndoRequest) -> Result<(), ApiError> {
        match self.0 {
            Port::InProcess(svc) => svc.apply_undo(&req.undo_kind, &req.undo_payload).await,
            Port::Http(client) => {
                let _: serde_json::Value = client.post("/internal/undo", &req).await?;
                Ok(())
            }
        }
    }
}
