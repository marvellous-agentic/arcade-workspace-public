# One call for many steps

`tools/run.mjs` starts services, runs tests by scenario and handles Git across many repositories, each with one command. It works for any project, on Windows, macOS and Linux. People and agents use the same commands.

It helps in two ways. You type one command instead of many, and you read a short answer instead of long logs: "97 passed, 3 failed" with three reasons. The full output stays in a file you open only when needed.

## Three parts, kept apart

| Part | Holds | Where it lives | Who changes it |
|---|---|---|---|
| The program, `tools/run.mjs` | How to start, test and handle Git. Knows no project. | Arcade-Workspace, the same for everyone | Arcade |
| The project map, `project-map.json` | Technical facts: services, repositories, APIs, how each one starts | The project's own repository | The project's developers |
| The scenarios, `scenarios/*.json` | What the business expects, and which test cases prove it | The project's repository, or the business's own | The business and its testers |

You read only the part you need. Starting services never needs the business files. A business change never touches the program.

## How they are linked

```
business area ─ scenario ─┬─ test cases        (what proves it)
                          └─ APIs ─ service ─┬─ repository
                                             ├─ other repositories it uses
                                             └─ services it needs
group = a named series of services and repositories
```

Each link is written once, and the program follows it in both directions. Ask about any name instead of reading files:

```
node tools/run.mjs map                  everything there is, in a few lines
node tools/run.mjs map cancel-order     one scenario: its APIs, services, repositories and cases
node tools/run.mjs map order-service    one service: what it needs, what needs it, which scenarios touch it
```

The map also shows what is missing: services that no scenario covers.

## Commands

Run them from the Arcade-Workspace folder. With several projects in `development`, add `--project development/<the folder with the map>`.

| You want to | One call |
|---|---|
| Start 15 services and 3 screens | `node tools/run.mjs up orders screens` (groups, services or `all`; what they need starts first) |
| Stop them | `node tools/run.mjs down orders screens` |
| See what is running | `node tools/run.mjs status` |
| Know why one fails | `node tools/run.mjs why order-service` |
| Run scenarios | `node tools/run.mjs test cancel-order refunds` (scenario, area or tag; one case is `cancel-order/twice`; `all` for every one) |
| Test one service or API | `node tools/run.mjs test --service order-service` or `--api orders.cancel` |
| Test what you changed | `node tools/run.mjs test --changed` |
| Start what the tests need first | add `--up` |
| See which cases would run | add `--list` |
| Run a prepared series of steps | `node tools/run.mjs do reset-data --set count=50` |
| See work in all repositories | `node tools/run.mjs git status` |
| Clone or update a series | `node tools/run.mjs git sync orders` |
| Begin a ticket in several | `node tools/run.mjs git start --ticket T-12 --name cancel order-service order-screen` |
| Commit, push and open pull requests | `node tools/run.mjs git submit --ticket T-12 --message "Cancel an order"`, check the list, then add `--yes` |

Results: exit code 0 is all good, 1 is a failure, 2 is refused or not proven. A test that could not run counts as **not run**, never as passed.

## The project map

`project-map.json` sits in one repository of the project. The other repositories are beside that one (`"folder": ".."`). `node tools/run.mjs map draft development` prints a first version from the repositories you have cloned. You add the rest.

```json
{
  "map": 1,
  "project": "shop",
  "folder": "..",
  "git": { "base": "https://github.com/example/", "branch": "dev", "work": "story/{ticket}-{name}", "protected": ["qa"] },
  "settings": { "count": "10" },
  "repos": { "shared-library": {}, "price-service": { "branch": "main" } },
  "groups": { "orders": ["order-service", "shared-library"], "screens": ["order-screen"] },
  "services": {
    "database": { "repo": "local-setup", "start": ["docker", "compose", "up", "-d", "database"], "stop": ["docker", "compose", "stop", "database"], "ready": { "port": 5432 } },
    "order-service": {
      "what": "Creates and cancels orders", "needs": ["database"], "uses": ["shared-library"],
      "start": ["docker", "compose", "up", "-d", "{names}"], "stop": ["docker", "compose", "stop", "{names}"],
      "logs": ["docker", "compose", "logs", "--tail", "300", "{name}"],
      "ready": { "url": "http://localhost:8080/health", "within": 120 }
    },
    "order-screen": { "needs": ["order-service"], "start": { "in": "order-screen", "run": ["npm", "run", "dev"] }, "stays": true, "ready": { "port": 3000 }, "open": "http://localhost:3000" }
  },
  "apis": { "orders.cancel": { "service": "order-service", "call": "DELETE /orders/{id}" } },
  "tasks": { "reset-data": { "what": "Puts the made-up test data back", "needs": ["database"], "steps": [["node", "seed.mjs", "--count", "{count}"]] } },
  "runners": {
    "java": { "in": "order-service", "run": ["mvn", "-q", "test", "-Dtest={tests}"], "join": ",", "report": "target/surefire-reports" },
    "go": { "in": "price-service", "run": ["go", "test", "-json", "-run", "^({tests})$", "./..."], "join": "|", "report": "go-json" }
  }
}
```

| Word | Meaning |
|---|---|
| `repos` | Repositories with no service of their own, or with another `url` or `branch`. A service's repository has the service's name unless `repo` says otherwise. |
| a command | A list of words, or `{"in": "<repository>", "run": [...], "within": <seconds>}`. Without `in` it runs in the map's folder. |
| `{name}`, `{names}` | The service, or all services being started. With `{names}`, services that share a command start in one call. |
| `{anything}` | A value from `settings`. `--set anything=value` changes it for one call. |
| `needs` / `uses` | Services that must run first / repositories whose code it includes |
| `ready` | How to tell it works: a `url` (with `status` codes if not 200 to 399), a `port` or a `run` command. Each service needs its own address. Without `ready`, a start is reported as not proven. |
| `stays` | The command keeps running, such as `npm run dev`. The program then keeps its log and stops it. |
| `paths` | In a repository with several services: the folders that belong to this one |
| `runners` | A test tool that runs many tests in one call. `report` is where it writes JUnit XML results, or `go-json`. |
| `tasks` | Any other series of steps worth one name |
| `scenarios` | The scenario folder or folders, when not `scenarios` beside the map. A business's own repository can be named here. |
| `parallel` | How many test calls run at once. 1 unless the tests are safe together. |

## The scenarios

One file per business area. It says what the business expects in its own words, then points to APIs and test cases. It holds no technical setup.

```json
{
  "area": "orders",
  "scenarios": {
    "cancel-order": {
      "what": "A shop can cancel an order until it is picked up",
      "source": "where the business decided this",
      "tags": ["daily"],
      "apis": ["orders.cancel"],
      "prepare": ["reset-data"],
      "cases": {
        "waiting": { "what": "A waiting order is cancelled", "runner": "java", "test": "CancelTest#waiting" },
        "twice": { "what": "Cancelling again is refused", "runner": "java", "test": "CancelTest#twice" },
        "whole-flow": { "run": ["node", "checks/cancel.mjs"] }
      }
    }
  }
}
```

- `test` is `Class#method`, `Class`, or the test's own name.
- A case with its own `run` passes when the command ends without an error.
- `prepare` names tasks to run before the scenario. `"alone": true` keeps a scenario apart from others that would disturb its data.
- `"offline": true` marks a scenario whose tests need no running service.

When a story adds or changes behaviour, its scenario and cases change with it. The program runs hundreds of cases in one call, but people and agents still write them.

## What it will not do

- It works on this computer only. It refuses ready addresses elsewhere and a Docker that points to another computer. It cannot see inside a project's own scripts, so those must stay local too.
- It never force-pushes, merges a pull request, or commits to a shared branch. `git sync` leaves a repository alone when it has work in progress.
- `git submit` sends nothing without `--yes`. It stops on private files such as `.env` or keys, and when the secrets check finds something.
- It hides passwords and tokens it recognizes in its answers. Log files keep the full output, so treat them as private.
- It runs the commands written in the map. Review a change to the map as you review code.
