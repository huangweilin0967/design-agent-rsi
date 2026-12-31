-- ============================================================
-- UX Knowledge · 设计知识库 服务端数据表
-- MySQL 5.7 / utf8mb4
--
-- 数据来源：AI 对话提取的 JSONL（articles / rules / changes），
-- 服务端导入解析后落库，前端通过 REST API 渲染。
-- 模型要点（见《字段与迁移说明》）：
--   · 一行 = 一个「文章修订」；规则修订通过 article_id+article_revision 绑定
--   · evidence 为文章内嵌短编号（S01），只在所属文章内解析
--   · 规则内嵌 checks（当前态）；执行记录按次追加到 kb_check_run，不覆盖历史
--   · 建议指向同版文章 + 受影响规则子集
-- ============================================================

-- 库名不写死在这里：由服务配置 DB_NAME 决定，启动迁移（src/db/migrate.js）用配置值建库并 USE。
-- 若手工执行本文件，请先 CREATE DATABASE/USE 到目标库（utf8mb4）。

-- ------------------------------------------------------------
-- 1. 知识文章（一行 = 一个文章修订）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_article (
  id               VARCHAR(32)  NOT NULL                COMMENT '文章稳定 ID，如 A-01',
  revision         INT          NOT NULL                COMMENT '修订号，从 1 起',
  schema_version   VARCHAR(8)   NOT NULL DEFAULT '2.0',
  is_example       TINYINT(1)   NOT NULL DEFAULT 0      COMMENT '示例标志，须与正式数据隔离',
  category         VARCHAR(64)  NOT NULL                COMMENT '主分类（V8 一级分类）',
  subcategory      VARCHAR(64)  DEFAULT NULL           COMMENT '二级分类',
  tag              VARCHAR(64)  DEFAULT NULL           COMMENT '可选观察项',
  domain           VARCHAR(64)  DEFAULT '通用设计'     COMMENT '业务领域（取 scope.domain，无则默认「通用设计」）',
  owner_team       VARCHAR(64)  DEFAULT '平台规范组'   COMMENT '维护团队（取 scope.owner_team，无则默认「平台规范组」）',
  scope_level      ENUM('company','domain','project') NOT NULL,
  scope_project_id VARCHAR(64)  DEFAULT NULL           COMMENT 'level=project 时必填',
  scope_domain     VARCHAR(64)  DEFAULT NULL,
  scope_version    VARCHAR(64)  NOT NULL,
  scope_context    VARCHAR(512) NOT NULL,
  status           ENUM('候选','可用','已归档') NOT NULL DEFAULT '候选',
  title            VARCHAR(256) NOT NULL,
  overview         TEXT         NOT NULL               COMMENT '结论概述',
  scenario         VARCHAR(512) NOT NULL               COMMENT '前提场景',
  boundary         TEXT                                COMMENT '适用边界',
  rationale        TEXT                                COMMENT '原因',
  rationale_type   VARCHAR(64)                         COMMENT '依据性质：设计师原意/观察/归纳目标/未证实假设',
  examples_json    JSON                                COMMENT '前后对比示例数组',
  resources_json   JSON                                COMMENT '可定位素材与使用限制',
  rule_ids_json    JSON                                COMMENT '本修订下规则 ID 快照（须与 kb_rule 实际一致）',
  evidence_json    JSON                                COMMENT '证据表 [{id,kind,locator,excerpt}]，短编号仅文章内唯一',
  gaps_json        JSON                                COMMENT '待确认事项',
  interpretation   TEXT                                COMMENT '材料支持什么、缺什么',
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id, revision),
  KEY idx_article_cat    (category, subcategory),
  KEY idx_article_status (status),
  KEY idx_article_recall (is_example, status),
  KEY idx_article_domain (domain),
  KEY idx_article_scope  (scope_level, scope_project_id),
  KEY idx_article_title  (title(64))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='知识文章修订（设计师阅读）';

-- ------------------------------------------------------------
-- 2. 规则（一行 = 一个规则修订，绑定文章修订）
--    注：when/then/use 是 MySQL 保留字，改名 when_cond/then_text/use_type
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_rule (
  id                VARCHAR(64)  NOT NULL               COMMENT '规则稳定 ID，如 A-01-R01',
  revision          INT          NOT NULL               COMMENT '规则修订号',
  article_id        VARCHAR(32)  NOT NULL               COMMENT '所属文章 ID',
  article_revision  INT          NOT NULL               COMMENT '绑定文章修订（快照展开）',
  schema_version    VARCHAR(8)   NOT NULL DEFAULT '2.0',
  is_example        TINYINT(1)   NOT NULL DEFAULT 0,
  status            ENUM('候选','可用','暂停','已归档') NOT NULL DEFAULT '候选',
  use_type          ENUM('仅供查阅','生成','验证','生成与验证') NOT NULL DEFAULT '仅供查阅',
  target            VARCHAR(256) NOT NULL               COMMENT '受控对象或任务',
  when_cond         TEXT         NOT NULL               COMMENT '适用前提（原字段 when）',
  then_text         TEXT         NOT NULL               COMMENT '做法或结论（原字段 then）',
  exception_text    TEXT                                COMMENT '例外（原字段 exception）',
  why               TEXT                                COMMENT '目标',
  fields_json       JSON                                COMMENT '分类专业参数（数值带单位）',
  evidence_ids_json JSON                                COMMENT '引用的证据短编号，在所属文章内解析',
  checks_json       JSON                                COMMENT '用例当前态 [{id,precondition,action,expected,method,result,observed,run_evidence}]',
  artifact_verified TINYINT(1)   NOT NULL DEFAULT 0      COMMENT '产物核验标记（false≠测试不通过）',
  depends_on_json   JSON                                COMMENT '依赖的其他规则 ID（文档 2.2：规则之间有依赖时）',
  authorized_at    DATETIME     DEFAULT NULL           COMMENT '授权为可生成的时间（recall/authorize 写入）',
  authorized_by    VARCHAR(64)  DEFAULT NULL           COMMENT '授权人',
  decision_json    JSON                                COMMENT '授权/撤回决定记录',
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id, revision),
  KEY idx_rule_article (article_id, article_revision),
  KEY idx_rule_status  (status, use_type),
  KEY idx_rule_recall  (is_example, status, use_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='规则修订（AI 取用与验证）';

-- ------------------------------------------------------------
-- 3. 变更建议（处理证据、差异、影响范围与决定）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_change (
  id                VARCHAR(64)  NOT NULL               COMMENT '建议稳定 ID，如 C-01',
  article_id        VARCHAR(32)  NOT NULL,
  article_revision  INT          NOT NULL               COMMENT '指向同一文章修订',
  schema_version    VARCHAR(8)   NOT NULL DEFAULT '2.0',
  is_example        TINYINT(1)   NOT NULL DEFAULT 0,
  scope_level       ENUM('company','domain','project') NOT NULL,
  scope_project_id  VARCHAR(64)  DEFAULT NULL,
  scope_domain      VARCHAR(64)  DEFAULT NULL,
  scope_version     VARCHAR(64)  NOT NULL,
  scope_context     VARCHAR(512) NOT NULL,
  rule_ids_json     JSON                                COMMENT '受影响的规则子集（可为空数组）',
  action            VARCHAR(16)  NOT NULL               COMMENT '待比对/新增/补充/修订/例外/关联',
  baseline_json     JSON                                COMMENT '{checked,match,ref,before} + snapshot/topic/checked_levels',
  change_text       VARCHAR(512) NOT NULL               COMMENT '建议摘要',
  counts_json       JSON                                COMMENT '{designers,tasks,modules,opposing_tasks} 去重统计',
  minimum_json      JSON                                COMMENT '门槛快照 {designers,tasks,modules}',
  window_json       JSON                                COMMENT '统计窗口 {start,end,timezone}',
  route             VARCHAR(64)  NOT NULL               COMMENT '处理路径',
  review_question   TEXT                                COMMENT '需人判断的问题',
  missing           TEXT                                COMMENT '证据缺口',
  status            VARCHAR(32)  NOT NULL               COMMENT '待处理/…（自由阶段值）',
  evidence_ids_json JSON                                COMMENT '支撑材料短编号',
  published_delta   TINYINT(1)   NOT NULL DEFAULT 0     COMMENT '审批后新增正式主题数',
  decision_json     JSON                                COMMENT '审批决定：处理人权限/时间/范围/结果/理由/修订号',
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_change_article (article_id, article_revision),
  KEY idx_change_status  (status, action)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='变更建议（证据、差异、影响与决定）';

-- ------------------------------------------------------------
-- 4. 用例执行记录（追加式历史，不覆盖 kb_rule.checks_json 当前态）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_check_run (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  rule_id        VARCHAR(64)  NOT NULL,
  rule_revision  INT          NOT NULL,
  check_id       VARCHAR(64)  NOT NULL               COMMENT '规则内用例 ID，如 A-01-R01-T01',
  result         ENUM('未执行','通过','不通过','无法判断') NOT NULL,
  observed       JSON                                COMMENT '实测观察',
  run_evidence_json JSON                             COMMENT '运行证据（通过/不通过时至少 1 条）',
  environment    VARCHAR(128)                        COMMENT '环境、版本',
  executed_by    VARCHAR(64)                         COMMENT '执行者',
  executed_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_run_rule (rule_id, rule_revision, check_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='用例执行记录（按次追加）';

-- ------------------------------------------------------------
-- 5. 导入批次日志
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_import_log (
  id           BIGINT       NOT NULL AUTO_INCREMENT,
  source       VARCHAR(256) NOT NULL               COMMENT '来源文件名/批次说明',
  articles     INT          NOT NULL DEFAULT 0,
  rules        INT          NOT NULL DEFAULT 0,
  changes      INT          NOT NULL DEFAULT 0,
  skipped      INT          NOT NULL DEFAULT 0     COMMENT '重复/无效跳过行数',
  errors_json  JSON                                COMMENT '逐行错误明细',
  operator     VARCHAR(64),
  imported_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='JSONL 导入批次';

-- ------------------------------------------------------------
-- 6. 知识目录（分类树）：专家可编辑、持久化；首次启动由 categoryService 种子写入原版 5 个一级 + 全部二级
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_category (
  id           INT          NOT NULL AUTO_INCREMENT,
  name         VARCHAR(64)  NOT NULL               COMMENT '一级分类名',
  icon         VARCHAR(32)  NOT NULL DEFAULT 'folder-open',
  rank         INT          NOT NULL DEFAULT 0      COMMENT '同级排序',
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_category_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='知识目录 · 一级分类';

CREATE TABLE IF NOT EXISTS kb_subcategory (
  id           INT          NOT NULL AUTO_INCREMENT,
  category_id  INT          NOT NULL               COMMENT '所属一级',
  name         VARCHAR(64)  NOT NULL               COMMENT '二级分类名',
  rank         INT          NOT NULL DEFAULT 0,
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_sub_name (name),
  KEY idx_sub_cat (category_id, rank)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='知识目录 · 二级分类';

-- ------------------------------------------------------------
-- 7. 迁移记录（启动时自动建表/补列用，版本可追溯）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kb_schema_migrations (
  id           INT          NOT NULL AUTO_INCREMENT,
  version      INT          NOT NULL,
  note         VARCHAR(255) DEFAULT NULL,
  applied_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_version (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='schema 迁移版本（服务启动自动写入）';
