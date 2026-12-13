<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <img src="docs/assets/readme/hero.en.svg" alt="Mothership — Build, publish, and share agent applications as a team" width="100%" />
</p>

<p align="center">
  <strong>A self-hosted enterprise control plane for DSH</strong><br />
  Browser-based workspaces · Shared applications through plugins · Centralized resources and access control
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/operations/deployment.md">Production deployment</a> ·
  <a href="docs/arch/architecture.md">Architecture</a> ·
  <a href="LICENSE">Apache 2.0</a>
</p>

## Overview

**Mothership gives teams a platform to build, publish, and share agent applications within their own infrastructure.**

It centrally hosts DeepSeek Harness (DSH) workspaces. Members access their own isolated environments through a browser, with no local DSH installation required. Models, sandboxes, skills, MCP, knowledge bases, and plugins are managed centrally and made available by organization.

Developers package business interfaces, tools, and workflows as plugins and submit them from their workspaces. Once an administrator reviews, publishes, and grants access, other members can install and use the applications in DSH. Teams can share their work and keep improving it through versioned releases.

## Features

### Customize the console with the same plugin framework as DSH

**One Mothership release can serve teams with different requirements.** Both the console and DeepSeek Harness use Cordis to manage plugins. Enterprises can ship their customizations as separate packages and choose which to install in each deployment.

Teams can bring their own workflows into the console and release them on their own schedule. When the platform changes, they can test and adapt the affected extensions independently.

[Explore console plugins](docs/arch/console-extensions.md) · [Build your first plugin](docs/developer/console-plugin-development.md) · [Install, upgrade and recover](docs/operations/console-extensions.md)

### Turn plugins into shared team applications

Applications follow a complete delivery path: from a developer's workspace, through the enterprise plugin catalog, to teammates' workspaces.

![Plugin workflow: build, submit and validate, review and authorize, install and use](docs/assets/readme/plugin-workflow.en.svg)

1. **Build and package**: Develop a plugin in your DSH workspace. After building it, select the project in **My submissions** and preview the files that will be published.
2. **Submit and validate**: Check compatibility, dependencies, and package contents. If validation fails, copy the diagnostics and suggested fixes into DSH, make the changes, and check again.
3. **Review and publish**: Administrators review each submitted version, publish it, grant access to organizations, and enable the plugin.
4. **Install and share**: Authorized members browse **Enterprise plugins** to view details, install, enable or disable plugins, and update to new versions when needed.

![Enterprise plugin center: manage submissions, published versions, and organization access](docs/assets/readme/plugin-center.png)

<p align="center"><sub>Plugin center: manage application versions and organization access. Development environment, Chinese UI; contributor names have been anonymized.</sub></p>

Plugins can declare dependencies on specific versions of enterprise resources. The platform checks access to both the plugin and its dependencies when publishing and during use. After access is revoked, the workspace disables the managed plugin on its next successful synchronization.

Browse DSH workspace plugins, source code, and installation instructions in [mothership-dsh-plugins](https://github.com/yyquiet/mothership-dsh-plugins).

### A dedicated DSH workspace for every member

- **Access through a browser**: The enterprise deploys and maintains the environment. Members use DSH's native chat interface and execution engine.
- **Keep workspace files**: Persistent workspaces retain files across stops, restarts, and expiration, with data managed through the workspace lifecycle.
- **Allocate runtime resources**: Manage pools, nodes, images, CPU, memory, storage reservations, and lease terms. Check instance status and workspace readiness.
- **Combine enterprise and personal integrations**: Members can use authorized enterprise resources and connect third-party resources within their own DSH workspaces.

### Models, knowledge, and tools in one place

![Mothership overview: browser access to DSH workspaces, centralized resources, and enterprise controls](docs/assets/readme/platform.en.svg)

| Resource | What teams can do |
| --- | --- |
| **Models** | Connect OpenAI-compatible and Anthropic models through LiteLLM. Manage model access, account budgets, and aggregated usage. |
| **Sandboxes** | Provision isolated member workspaces and tool runtimes. Centrally manage resource pools, nodes, and instances. |
| **Skills** | Import complete Skill packages, preview files and version differences, and publish them to authorized organizations. |
| **MCP** | Configure HTTP / stdio MCP services, test their tools, and let the platform host enterprise connections and upstream credentials. |
| **Agent presets** | Combine instructions, skills, MCP, and knowledge bases into DSH presets with pinned dependency versions. |
| **Knowledge bases** | Optionally connect a separately deployed WeKnora instance to manage documents and retrieve knowledge from DSH with access checks. |
| **Plugins** | Submit from member workspaces, review each version, publish and grant access, and share installable agent applications across teams. |

### Centralized organization, access, and model gateway controls

![Model gateway: manage enterprise models, validation status, organization access, account budgets, and usage](docs/assets/readme/model-gateway.png)

<p align="center"><sub>Model gateway: centralized model access, budgets, and usage. Chinese UI; the enterprise gateway URL has been anonymized.</sub></p>

- **Users and organizations**: Invite members, separate platform and organization management responsibilities, and manage the active status of accounts, organizations, and memberships.
- **Resource access**: Grant access to all organizations or selected organizations. Manage configuration, publication, and authorization separately, with access checked again during distribution and invocation.
- **Model gateway and usage**: Manage provider connections and organization access centrally. Set budgets per platform account and track spending and token usage across organizations.
- **Versions and changes**: Save drafts before publishing, retain versions and operation records, inspect dependencies and change impact, and withdraw or restore versions.
- **Enterprise credentials**: Keep upstream model provider and enterprise MCP credentials in the control plane and gateway, out of members' DSH sandboxes.

## Quick start

You need Docker Engine or Docker Desktop, Docker Compose **2.20.0+**, and an environment that supports privileged Linux containers. The first startup builds the application and sandbox images; allow time and host resources for this step.

### 1. Get the source and initialize configuration

```sh
git clone https://github.com/yyquiet/mothership.git
cd mothership
./scripts/stack init
```

Edit `deploy/private/compose.env` to configure the administrator email and password. Skip initialization if configuration already exists.

### 2. Start dependencies and verify workspace storage

```sh
./scripts/stack configure
./scripts/stack up deps
./scripts/stack verify-persistence
```

After verification succeeds, set `SANDBOX_VERIFIED_PERSISTENCE` to `true` in `deploy/private/compose.env`.

### 3. Start the platform

```sh
./scripts/stack configure
./scripts/stack up all
./scripts/stack status all
```

Open **[http://localhost:5173](http://localhost:5173)** and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from your local `deploy/app.env` file.

After signing in, create an organization and invite members. In **Model gateway**, connect models, authorize organizations, and set account budgets. Then publish enterprise resources and allocate member workspaces. The initial model catalog is empty and account budgets default to 0; complete this configuration before calling enterprise models.

For production domains, HTTPS, workspace ingress, and backups, see the [deployment guide](docs/operations/deployment.md). The current deployment targets a single host; MCP session state is not shared across replicas.

## Documentation

The linked guides below are currently in Chinese.

| Guide | Contents |
| --- | --- |
| [Local development setup](docs/developer/local-deployment.md) | Run dependencies in Docker and develop with Bun and Vite |
| [Production deployment](docs/operations/deployment.md) | Single-host HTTPS deployment, verification, upgrades, and backups |
| [Console plugins](docs/arch/console-extensions.md) | Enterprise extensions, development, and release management |
| [System resources](docs/arch/system-resources.md) | Plugin submissions, reviews, resource publication, versions, and authorization |
| [Model gateway](docs/arch/model-gateway.md) | Model connections, account budgets, costs, and usage boundaries |
| [Knowledge base deployment](docs/operations/knowledge.md) | Connecting and operating the optional WeKnora service |
| [Architecture](docs/arch/architecture.md) | Package responsibilities, module boundaries, and runtime structure |
| [Development guide](docs/developer/development.md) | Local development, testing, and module creation |
| [UI guidelines](docs/developer/ui-guidelines.md) | Brand, shared theme, and page components |

See the [full documentation index](docs/README.md) for more.

## Contributing

Share use cases and report problems through [Issues](https://github.com/yyquiet/mothership/issues), or submit a [Pull Request](https://github.com/yyquiet/mothership/pulls) to improve the code and documentation.

Before you start, read the [collaboration instructions](AGENTS.md) and [development guide](docs/developer/development.md). Keep each change focused on a clear problem, include appropriate verification, and describe the change and results in your pull request.

## License

Mothership is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their respective licenses.
