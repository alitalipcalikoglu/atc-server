// What each REST API endpoint does, in the panel's language (the OpenAPI file keeps English).
import * as m from '#lib/paraglide/messages.js';

export const ENDPOINT_LABELS: Record<string, () => string> = {
	'GET /server': m.api_ep_server,
	'GET /server/update': m.api_ep_server_update_state,
	'POST /server/update': m.api_ep_server_update,
	'GET /alerts': m.api_ep_alerts,
	'GET /sites': m.api_ep_sites,
	'GET /sites/{id}': m.api_ep_site,
	'POST /sites/{id}/deploy': m.api_ep_site_deploy,
	'GET /apps': m.api_ep_apps,
	'GET /apps/{id}': m.api_ep_app,
	'POST /apps/{id}/deploy': m.api_ep_app_deploy,
	'POST /apps/{id}/start': m.api_ep_app_start,
	'POST /apps/{id}/stop': m.api_ep_app_stop,
	'POST /apps/{id}/restart': m.api_ep_app_restart,
	'POST /apps/{id}/reload': m.api_ep_app_reload,
	'GET /containers': m.api_ep_containers,
	'POST /containers/{id}/start': m.api_ep_container_start,
	'POST /containers/{id}/stop': m.api_ep_container_stop,
	'POST /containers/{id}/restart': m.api_ep_container_restart,
	'GET /databases': m.api_ep_databases,
	'GET /databases/{id}/log': m.api_ep_database_log,
	'GET /databases/{id}/log/{piece}': m.api_ep_database_piece,
	'GET /databases/{id}/base/{base}': m.api_ep_database_base,
	'POST /databases/{id}/hand-over': m.api_ep_database_hand_over,
	'POST /databases/{id}/guard': m.api_ep_database_guard,
	'GET /witness/{id}': m.api_ep_witness_watches,
	'POST /witness/{id}': m.api_ep_witness,
	'POST /witness/{id}/close': m.api_ep_witness_close,
	'POST /witness/{id}/end': m.api_ep_witness_end,
	'GET /services': m.api_ep_services,
	'POST /services/{name}/start': m.api_ep_service_start,
	'POST /services/{name}/stop': m.api_ep_service_stop,
	'POST /services/{name}/restart': m.api_ep_service_restart,
	'GET /backups': m.api_ep_backups,
	'POST /backups/run': m.api_ep_backup_run,
	'GET /jobs/{id}': m.api_ep_job
};
export const endpointLabel = (e: { method: string; path: string; summary: string }): string =>
	ENDPOINT_LABELS[`${e.method} ${e.path}`]?.() ?? e.summary;
