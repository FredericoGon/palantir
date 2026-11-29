# Roles belong to Isengard, not to projects

Role descriptions (implementer, reviewer, and so on) are owned by Isengard and shared by every project; a project picks which roles its pipeline uses but cannot rewrite a role. This is so lessons learned in one project can improve the role everywhere: agents record lessons, Isengard reviews the ones that hold for the role in general, and those can become changes to the role description. If each project kept its own copy of a role, an improvement found in one project would never reach the others. Lessons that only hold for one project stay with that project instead.

Role descriptions live in this public repo. Because Isengard is also used on work projects, a role lesson is accepted only once it is worded generically, with nothing from the project it came from.

## Considered options

- **Default roles that projects override with their own files**: rejected because every override is a fork of the role that stops receiving improvements.
- **Keeping improved roles in a private role library outside this repo**: rejected for simplicity; the generic-wording rule above is what keeps work details out instead.
