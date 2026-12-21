import { GoogleGenAI } from '@google/genai';

export interface IssueInvestigationOutput {
  rootCause: string;
  proposedResolution: string;
  recommendedRiskLevel: 'low' | 'medium' | 'high';
  validationPlan: string[];
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export async function investigateMaintenanceIssue(params: {
  repositoryName: string;
  title: string;
  description: string;
  severity: string;
}): Promise<{ configured: boolean; result?: IssueInvestigationOutput; error?: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      configured: false,
      error: 'GEMINI_API_KEY is not configured in environment secrets.',
    };
  }

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'You are a senior software reliability engineer inside NightWatch AI. Analyze maintenance or vulnerability issues concisely, identify root causes, propose minimal safe fixes, classify change risk, and provide concrete verification steps. Never invent test results or repository health scores.',
      input: `Repository: ${params.repositoryName}\nSeverity: ${params.severity}\nIssue: ${params.title}\nContext: ${params.description}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            rootCause: { type: 'string' },
            proposedResolution: { type: 'string' },
            recommendedRiskLevel: { type: 'string', enum: ['low', 'medium', 'high'] },
            validationPlan: { type: 'array', items: { type: 'string' } },
          },
          required: ['rootCause', 'proposedResolution', 'recommendedRiskLevel', 'validationPlan'],
        },
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      return { configured: true, error: 'Gemini returned an empty investigation response.' };
    }
    const parsed = JSON.parse(raw) as IssueInvestigationOutput;
    return { configured: true, result: parsed };
  } catch (err) {
    return {
      configured: true,
      error: err instanceof Error ? err.message : 'Gemini investigation failed',
    };
  }
}
