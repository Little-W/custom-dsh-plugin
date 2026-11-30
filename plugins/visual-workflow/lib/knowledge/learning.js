// Observe committed user events and expose only the current session's pending
// corrections at assembly. No background provider request or message replay.
import { feedbackOfEvent } from './feedback.js';
import { knowledgeRuleOf } from './prompt.js';

export function registerFeedbackLearning(ctx, service, options = {}) {
    const writes = new Set();
    const observe = (session, event) => {
        if (options.autoCaptureFeedback === false || service.disposed) return;
        const candidate = feedbackOfEvent(session, event);
        if (!candidate) return;
        const write = service.observeFeedback(candidate).catch(error => {
            service.logger.warn?.(`[visual-workflow] knowledge feedback intake failed: ${error.message}`);
        }).finally(() => writes.delete(write));
        writes.add(write);
    };
    const disposeEvent = ctx.on('session/event', observe);
    // Native user/message is committed after assembly. The durable inbox owns
    // the same message before assembly, so observe admission for first-step use.
    const disposeInbox = ctx.on('agent/inbox/inserted', ({ agent, message }) => observe(agent.session, { type: 'user/message', data: message }));
    const disposePrompt = ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const assembly = await next();
        if (!assembly || service.disposed) return assembly;
        const scope = context?.scope ?? context?.agent;
        const sessionId = String(scope?.id ?? '');
        // New DSH versions freeze tools before prompt assembly and keep them on
        // the prepared toolSet; presentation no longer carries assembly.tools.
        const schemas = assembly.tools ?? ctx.get('tools')?.schemas?.(scope, context?.toolSet) ?? [];
        const names = schemas.map(tool => tool.name);
        const canCapture = names.includes('wf_knowledge_capture') || (names.includes('run_code') &&
            (ctx.get('tools')?.schemas?.(scope) ?? []).some(tool => tool.name === 'wf_knowledge_capture'));
        if (!canCapture) return assembly;
        await Promise.all([...writes]);
        const text = sessionId ? await service.feedbackContext(sessionId) : '';
        const sections = (assembly.sections ?? []).filter(section => section.name !== 'visual-workflow:knowledge');
        sections.push({ name: 'visual-workflow:knowledge', text: knowledgeRuleOf(service.systemLanguage()), interpolate: false });
        const contexts = (assembly.contexts ?? []).filter(item => item.name !== 'visual-workflow:user-feedback');
        if (text) contexts.push({ name: 'visual-workflow:user-feedback', text, interpolate: false, required: true });
        return { ...assembly, sections, contexts };
    });
    return () => { disposeEvent?.(); disposeInbox?.(); disposePrompt?.(); };
}
