/** What an agent reads before using the app's tools; served by the `read_guide` tool. */
export const GUIDE = `# Using Apache Superset from an agent

Superset here sees the organization's object types as tables. Every query runs as the person you act for, so
row policies and markings apply and some columns may come back empty. Tables are the object types' API names,
unqualified, in schema \`public\`; there is one database, named "Heizen: <organization>".

## Calling a tool

- Every tool but get_chart_type_schema takes one argument, \`request\`, an object holding the fields its description lists.
  Pass \`{"request": {}}\` when a tool has no fields.
- Ids and identifiers are Superset's own, taken from the list_* tools. Never invent one.
- A tool that writes (marked in its description) only says what it would do until you pass \`confirm: true\`; a viewer cannot use it.
- Links in answers open inside the console. Give them to the person as they are.
- A failure comes back as an error message; read it, fix the request, and try again once.

## Finding what exists

Always pass \`select_columns\` to a list_* tool. Without it the call can fail with an empty \`{"code":"failed","message":""}\`.
Start with the id and the name, and widen only if you need more:

- list_databases: \`{"request": {"select_columns": ["id", "database_name"]}}\`
- list_datasets: \`{"request": {"select_columns": ["id", "table_name"]}}\`
- list_charts: \`{"request": {"select_columns": ["id", "slice_name"]}}\`
- list_dashboards: \`{"request": {"select_columns": ["id", "dashboard_title"]}}\`

1. list_databases gives the one database id. Tools that take a database id accept only that one.
2. list_datasets / get_dataset_info give datasets (a table or a saved query) with their columns and metrics.
   A table is usable in a chart only once it is a dataset: create one with create_virtual_dataset (a SELECT over object types).
3. list_charts, get_chart_info, list_dashboards, get_dashboard_info show what people already built. Look before creating.

## Column names

Queries run on the real table, so use the physical names. Read \`columns[].column_name\` from get_dataset_info before writing SQL
or naming a column in a chart; the property names you saw elsewhere in the ontology can differ (for example a pipeline may
expose \`order_status_norm\` as \`order_status\`). When a query fails with "Referenced column ... not found", the error lists
the candidate columns that do exist: use one. Note which column has \`is_dttm: true\`; that is the time column.

## Grouping: use a virtual dataset

The engine rejects the SQL Superset writes for a \`group_by\` on a plain table ("Alias with name ... exists, but aliases cannot
be used as part of an expression in the GROUP BY"). So when a chart needs grouping, aggregate first:

1. create_virtual_dataset with a SELECT that groups by position, and use the physical column names:

       SELECT date_trunc('month', created_at) AS order_month,
              order_status_norm AS status,
              COUNT(*) AS order_count,
              SUM(amount_usd) AS total_amount
       FROM orders
       GROUP BY 1, 2
       ORDER BY 1, 2

2. Chart that dataset. \`group_by\` works there, and the aggregation is already done, which is also faster.

Truncate time in the SQL (\`date_trunc\`) as above. \`time_grain\` is ignored on a virtual dataset, because a computed column is not
seen as temporal; use \`time_grain\` only on a plain table whose x-axis column is a real DATE or TIMESTAMP.

## Building a chart

1. Pick a dataset id and read its columns with get_dataset_info.
2. Call get_chart_type_schema for the chart type you want, then build \`config\` to match it.
   \`config.chart_type\` is required; types include xy (line, bar, area, scatter), table, pie, pivot_table, mixed_timeseries and big_number.
3. Start with the smallest config that works, then add to it: \`chart_type\`, \`x\` and \`y\`, then \`kind\`, \`group_by\` and \`time_grain\`.
   Styling (\`stacked\`, \`legend\`, axis titles) and \`generate_preview\` with \`preview_formats\` can fail with an opaque
   "400: Internal error in generate_chart". Leave them out; the person can style the chart in Explore.

       {"request": {"dataset_id": 7, "chart_name": "Orders by status",
         "config": {"chart_type": "xy", "kind": "bar",
           "x": {"name": "order_month"},
           "y": [{"name": "order_count", "aggregate": "SUM"}],
           "group_by": [{"name": "status"}]},
         "save_chart": true}}

4. generate_chart with \`save_chart: false\` previews; with \`save_chart: true\` (and confirm) it is kept.
5. update_chart changes a saved chart; get_chart_data returns its rows.

## Dashboards

generate_dashboard takes saved chart ids and a title (\`chart_ids\`, \`dashboard_title\`, optionally \`published\`).
add_chart_to_existing_dashboard adds one more.

## Alerts

create_alert makes an alert that tells people in the console's inbox; there is no other destination to choose.
It takes \`name\`, \`database_id\`, \`sql\` (one row, one column), \`operator\` and \`threshold\`, \`crontab\`, optionally
\`timezone\` and \`grace_period_minutes\`, and exactly one of \`chart_id\` or \`dashboard_id\`: the notification links there.
Test the SQL with execute_sql first. The owners are told when it fires, then not again for the grace period; the caller is
always one, and \`owner_ids\` may add people of the same organization, never anyone else. The notification carries a link,
not data. An alert is only created after the person confirms.

list_alerts shows the organization's alerts with their condition, schedule, last state and owners; call it before changing
or deleting one, to get its \`alert_id\`. update_alert changes only the fields it is given (including \`active: false\` to
pause an alert and \`owner_ids\` to replace its owners, from the same organization). delete_alert removes an alert and
its history for good; both wait for the person to confirm.

## The order that avoids every known failure

1. list_* with \`select_columns\`, to find the database, dataset and charts that exist.
2. get_dataset_info on the dataset, for physical column names and the time column.
3. If the chart groups or buckets time, create_virtual_dataset with positional GROUP BY and date_trunc in the SQL.
4. generate_chart with the minimal config, one chart at a time.
5. generate_dashboard with the saved chart ids.

## Asking a question in SQL

execute_sql runs one read-only SELECT over the object types. Results above about nine thousand rows are refused:
aggregate or filter instead. Prefer a chart when the person wants to keep or share the answer; save_sql_query keeps a query.
open_sql_lab_with_context and generate_explore_link return a link to continue in Superset.

## Habits that avoid trouble

- Name the object types and columns you used, and say when a column was empty because of access.
- Create a dataset once and reuse it; do not make one per chart.
- Ask the person before deleting-style changes such as update_chart on someone else's chart.
`;
