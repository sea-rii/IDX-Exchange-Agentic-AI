# Architecture

```mermaid
flowchart TD
  subgraph IN["Ways in"]
    WAPP["WhatsApp self-chat"]
    WEB["Web chat<br/>web-app · 127.0.0.1:3000"]
  end

  WAPP --> OC["OpenClaw gateway<br/>whatsapp-assistant skill"]
  OC --> WTS["whatsapp.ts<br/>Week 10"]
  WEB --> SRV["server.ts<br/>Week 12"]

  WTS --> EA{"Email agent<br/>Week 11"}
  SRV --> EA

  EA -->|"email request"| DR["Draft + approval code<br/>nothing sent yet"]
  DR -->|"user replies SEND code"| GM["Gmail via nodemailer"]
  EA -->|"anything else"| OR{"Orchestrator · Week 9<br/>rules first, gpt-4o-mini last"}

  OR --> PS["propertySearchAgent<br/>Weeks 2–4"]
  OR --> MS["marketStatsAgent<br/>Week 5"]
  OR --> RA["recommendationAgent<br/>Weeks 6–7"]
  OR --> RG["ragAgent<br/>Week 8"]
  OR --> ED["emailDraftAgent<br/>Week 9 · draft only"]

  PS --> RP[("rets_property<br/>active listings")]
  MS --> CS[("california_sold<br/>sold comps")]
  MS --> RP
  RA --> RP
  RA --> CS
  RA --> EMB[("Embedding index<br/>L_Remarks vectors")]
  RG --> DOC[("Doc index<br/>glossary + MLS field definitions")]
  PS --> SES[("Session files<br/>multi-turn memory")]

  GR["Guardrails: read-only SQL, 50 rows max,<br/>secrets redacted in logs, approval gate on every email"]
  GR -.- EA
```