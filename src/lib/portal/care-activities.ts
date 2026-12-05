import { PortalError, text } from './validation';

export function careActivities(fields: FormData) {
  const titles = fields.getAll('activity_title');
  const instructions = fields.getAll('activity_instruction');
  if (titles.length < 1 || titles.length > 12 || titles.length !== instructions.length) throw new PortalError('Add between 1 and 12 activities, each with a title and instructions.');
  return titles.map((title, index) => ({
    title: text(title, `Activity ${index + 1} title`, 150),
    instruction: text(instructions[index], `Activity ${index + 1} instructions`, 1000),
  }));
}
