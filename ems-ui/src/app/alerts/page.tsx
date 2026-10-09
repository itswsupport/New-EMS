import Filters from "@/components/Filters";
import AlertSettingsForm from "@/components/AlertSettingsForm";
import DbError from "@/components/DbError";
import EmptyPlant from "@/components/EmptyPlant";
import { Panel, Notice } from "@/components/Panel";
import { getAlertSettings } from "@/lib/alert-settings";
import { digestStatus } from "@/lib/digest-scheduler";
import { istDateTime } from "@/lib/format";
import { mailConfig, mailProblems } from "@/lib/mail";
import { getSelectedPlant } from "@/lib/plant";
import { getTopology } from "@/lib/topology";

export const dynamic = "force-dynamic";

/**
 * E-mail alerts: who gets the daily shop-day e-mail for the selected plant,
 * when, and the limits it judges the day against. The mailbox that sends is
 * server configuration and is only shown here.
 */
export default async function AlertsPage() {
  try {
    const { plant, config } = await getSelectedPlant();
    const topo = await getTopology(plant);
    if (topo.allIds.length === 0) {
      return (
        <>
          <Filters title="E-mail alerts" range="24h" />
          <EmptyPlant plantName={config?.name} />
        </>
      );
    }

    const settings = await getAlertSettings(plant);
    const problems = mailProblems();
    const mail = mailConfig();
    const status = digestStatus(plant);
    const plantName = config?.name ?? plant;

    return (
      <>
        <Filters title="E-mail alerts" range="24h" />

        {settings.tableMissing && (
          <Notice kind="error">
            <span>
              <strong className="font-medium text-foreground">Settings cannot be saved yet.</strong>{" "}
              The <code className="normal-case">alert_settings</code> table does not exist — run database
              migration 0008 on the server. Until then the daily e-mail uses the server defaults shown
              below.
            </span>
          </Notice>
        )}

        {problems.length > 0 && (
          <Notice>
            <span>
              <strong className="font-medium text-foreground">E-mail is not set up on this server.</strong>{" "}
              {problems.join("; ")}. Settings can still be saved; nothing is sent until the sending
              mailbox is configured (see docs/email-digest.md).
            </span>
          </Notice>
        )}

        <div className="grid grid-cols-12 gap-3 pb-4">
          <Panel
            title={`Daily e-mail — ${plantName}`}
            help="One e-mail per day, after the shop day ends at 06:00, with the day's alerts and a per-meter summary from the Readings page. **Send to** takes several addresses. **Power factor alert** and **meter offline** are the limits the day is judged against; **contract demand** is the kVA on the electricity bill that the high-demand alert compares with."
            span="col-span-12 lg:col-span-8"
          >
            {/* key: switching plant re-renders this page in place; the form must
                start again from that plant's values, not keep the last one's. */}
            <AlertSettingsForm
              key={plant}
              plant={plant}
              canSend={problems.length === 0}
              canSave={!settings.tableMissing}
              initial={{
                enabled: settings.enabled,
                recipients: settings.recipients.join("\n"),
                sendTime: settings.sendTime,
                pfMin: String(settings.pfMin),
                offlineMinutes: String(settings.offlineMinutes),
                contractKva: config?.contractKva === null || config?.contractKva === undefined ? "" : String(config.contractKva),
              }}
            />
          </Panel>

          <Panel title="Status" span="col-span-12 lg:col-span-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11.5px] normal-case">
              <dt className="text-muted-foreground">Sending from</dt>
              <dd>{mail ? mail.from : <span className="text-bad">not set up on this server</span>}</dd>
              <dt className="text-muted-foreground">Settings</dt>
              <dd>
                {settings.stored
                  ? `saved${settings.updatedAt ? ` ${istDateTime(settings.updatedAt)} IST` : ""}`
                  : "server defaults (nothing saved yet)"}
              </dd>
              <dt className="text-muted-foreground">Daily e-mail</dt>
              <dd>
                {!settings.enabled
                  ? "off"
                  : !status.active
                    ? "waiting for the mailbox to be set up"
                    : status.nextFireAt
                      ? `next at ${istDateTime(status.nextFireAt)} IST${status.retrying ? " (retrying a failed send)" : ""}`
                      : "planning…"}
              </dd>
              <dt className="text-muted-foreground">Last send</dt>
              <dd>
                {status.last
                  ? status.last.ok
                    ? `${istDateTime(status.last.at)} IST — ${status.last.subject}`
                    : `${istDateTime(status.last.at)} IST — failed: ${status.last.error}`
                  : "none since the server started"}
              </dd>
            </dl>
            <p className="mt-3 text-[10.5px] normal-case text-muted-foreground">
              Settings are per plant: switch plant at the top to edit another. The sending mailbox and its
              password are set on the server, not here.
            </p>
          </Panel>
        </div>
      </>
    );
  } catch (err) {
    return <DbError error={err} />;
  }
}
