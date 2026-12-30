import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evaluateFrozenPriceCompare} from '../../../analytics/frozen-price-window-evaluator.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const worktreeRoot=resolve(here,'../../../..');
const repositoryRoot=resolve(worktreeRoot,'../..');
const defaultSourceDir=resolve(repositoryRoot,'pump-report/.private/root-universal-check-20261221-v1');
const defaultPlanPath=resolve(repositoryRoot,'../outputs/pump-audit-20261221/learning-v1/WINDOW_PLAN.json');
const planPath=process.env.LEARN_T03_PLAN_PATH??defaultPlanPath;
const sourceDir=process.env.LEARN_T03_SOURCE_DIR??defaultSourceDir;
const outputPath=process.argv[2]??null;

const planBytes=await readFile(planPath);
const sourceInputs=await Promise.all(['SOURCE0','SOURCE3','SOURCE6'].map(async name=>({name,bytes:await readFile(resolve(sourceDir,`${name}.private.json`))})));
const result=evaluateFrozenPriceCompare({plan_bytes:planBytes,source_inputs:sourceInputs});
const encoded=JSON.stringify(result,null,2)+'\n';
if(outputPath){const destination=resolve(outputPath);if(!destination.startsWith(here+'/'))throw new Error('OUTPUT_MUST_STAY_IN_HANDOFF_DIRECTORY');await mkdir(dirname(destination),{recursive:true});await writeFile(destination,encoded,{flag:'w'});process.stdout.write(JSON.stringify({written:destination,reproducibility_sha256:result.reproducibility_sha256,metrics:result.metrics.score_by_model,window_counts:result.windows,eligible_for_activation:result.eligible_for_activation}));}
else process.stdout.write(encoded);
