# cf-checkin-sync

定时从上游拉取签到台的最新代码，自动部署到 Cloudflare。

## 这东西解决什么问题

[`checkin`](https://github.com/adgykun/checkin) 的代码来自上游项目 [chevy222/app-cf-checkin](https://github.com/chevy222/app-cf-checkin)。

那些要签到的站点（AI 服务、网盘）会时不时改版，签到接口一变，旧代码就失效。上游作者会跟进修复并发新版本。

这个任务每 6 小时去看一眼有没有新版本，有就自动拉下来部署。你不用手动操作。

## 工作原理

```
1. GET https://github.com/chevy222/app-cf-checkin/releases/latest
   → 跟随重定向，从 Location 里解析出 tag（比如 v0.8.0）

2. 读 SYNC_KV 里的 last_tag
   → 如果和最新 tag 相同，跳过（本轮结束）

3. GET https://github.com/.../releases/download/<tag>/worker.js
   → 下载构建好的 Worker 代码

4. PUT https://api.cloudflare.com/client/v4/accounts/<acc>/workers/scripts/checkin
   → multipart 上传，metadata 里带上 CHECKIN_KV 绑定
   → 同时 PUT /schedules 把 cron 配回去

5. 写 SYNC_KV: last_tag = <tag>
```

## 它跑在哪

**GitHub Actions**，`17 */6 * * *`（每 6 小时的 17 分）。

这个任务**对延迟完全不敏感** —— 6 小时的周期，GitHub 延迟 2 小时也无所谓。所以用自带的 `schedule` 就够了，不需要外部触发（配了也行，见下）。

## ⚠️ 它会覆盖你的修改

这个任务是**整文件覆盖**部署。

如果你直接改了 [`checkin`](https://github.com/adgykun/checkin) 仓库里的 `index.js`，最多 6 小时后就会被上游版本冲掉。

**要改 checkin 的正确做法**：

```bash
# 1. 停掉这个 sync（删掉 cron 或直接禁用 workflow）
#    在仓库 Settings → Actions 里 Disable workflow，
#    或者把 .github/workflows/sync.yml 的 on.schedule 注释掉

# 2. 再改 checkin 的代码
# 3. 改完后如果想恢复自动同步，先把上游的改动 merge 进来
```

## 为什么单独一个仓库

因为它操作的是**别的仓库部署的 Worker**（`checkin`）。

放一起的话会有循环依赖的隐患：sync 覆盖 checkin，如果 sync 自己也在 checkin 里，那就自己覆盖自己了。

## 部署

推到 GitHub 就生效。

手动跑一次：

```bash
gh workflow run sync.yml
```

强制重新部署（忽略 `last_tag`）：

```bash
gh workflow run sync.yml -f force=1
```

或者走它的 HTTP 接口（Worker 版本自带，Actions 版不用）：

```
GET /?key=<SYNC_KEY>&force=1
```

### 配置 cron-job.org 外部触发（可选）

6 小时周期其实不需要。但如果想确保准点：

```bash
curl -X PUT https://api.cron-job.org/jobs \
  -H "Authorization: Bearer $CRON_JOB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "job": {
      "title": "cf-checkin-sync 签到同步",
      "url": "https://api.github.com/repos/adgykun/cf-checkin-sync/actions/workflows/sync.yml/dispatches",
      "enabled": true,
      "requestMethod": 1,
      "requestTimeout": 30,
      "schedule": {
        "timezone": "Asia/Shanghai",
        "hours": [0, 6, 12, 18],
        "mdays": [-1],
        "minutes": [17],
        "months": [-1],
        "wdays": [-1],
        "expiresAt": 0
      },
      "extendedData": {
        "headers": {
          "Authorization": "Bearer GITHUB_PAT",
          "Accept": "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json"
        },
        "body": "{\"ref\":\"main\"}"
      },
      "notification": { "onFailure": true, "onSuccess": false, "onDisable": true }
    }
  }'
```

## 需要的凭据

| Secret | 说明 |
|---|---|
| `CF_API_TOKEN` | Cloudflare API Token（需要 Workers Scripts:Edit） |
| `CF_ACCOUNT_ID` | 账号 ID |
| `CHECKIN_KV_ID` | checkin 的 KV 命名空间 id（部署时必须绑回去，否则签到数据全丢） |
| `SYNC_KV_ID` | 本任务记录 `last_tag` 的 KV id |
| `SYNC_KEY` | 手动触发口令（可选） |
| `HEALTHCHECKS_URL` | 心跳地址（可选） |

### ⚠️ `CHECKIN_KV_ID` 不能搞错

部署时如果 KV 绑定配错或漏掉，新版本会绑定到空 KV 上：

- 所有账号配置丢失
- 所有签到历史丢失
- 看起来任务在跑，但每个站点都报「未配置」

这是最容易出事的地方。改这个 secret 之前先确认 KV id：

```bash
wrangler kv namespace list
```

## 失败通知

同步失败时自动推飞书。

**常见失败原因**：

| 原因 | 表现 |
|---|---|
| 上游没发 release | `无法取得最新 tag` |
| 下载 worker.js 失败 | `下载 worker.js 失败 404` |
| CF token 失效 | `上传失败 HTTP 403` |
| `CHECKIN_KV_ID` 配错 | 部署成功但签到全挂（这个不会让 workflow 失败，要另查） |

实现是根目录的 `notify.sh`，在 workflow 的 `if: failure()` 步骤里调用。

**两个坑**：

- **飞书失败时也返回 HTTP 200**，真正要看响应体里的 `code` 字段。
  `{"code":0}` 是成功，`{"code":9499}` 是失败。只判断 HTTP 状态码会把失败当成功。
- **JSON 转义不能依赖 python3**。最初用 `python3 -c 'json.dumps(...)'`，
  本地 Git bash 没有它，转义直接失败，飞书回 9499 Bad Request。
  现在改成纯 bash 字符串替换，零依赖。

通知失败不影响主任务 —— `notify.sh` 退出码永远是 0。

## 出问题怎么查

**一直 skipped**：说明 `last_tag` 已经是最新的。想强制部署用 `force=1`。

**Actions 报「上游下载失败」**：可能上游还没发 release，或者 GitHub 被墙。手动访问一次 release 页面确认。

**部署成功但签到全挂了**：检查 `CHECKIN_KV_ID` 是否正确。这是最可能的原因。

**部署失败 `HTTP 400`**：看返回的 `errors` 字段。常见的是 `compatibility_date` 太新（改小一点）或者 KV 绑定格式不对。

**上游 tag 解析失败**：`latestTag()` 用的是跟随重定向取 `Location`。如果 GitHub 改了行为（比如不再重定向），得调整解析逻辑。

## 上游项目

[chevy222/app-cf-checkin](https://github.com/chevy222/app-cf-checkin)

它的 release 里附带构建好的 `worker.js`，所以这个任务不需要自己编译 —— 直接下载现成的上传。

## 许可

MIT
