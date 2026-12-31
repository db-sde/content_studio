import { imagesLine, namesLine, withWhom, wordpressLine } from './boardRules';
import { link, primaryButton, td, th } from './styles';

// The approved blogs on the board, each with what its draft in WordPress has and still needs. `title(blog)`: its name, as the
// board shows it. `problem`: why WordPress couldn't be asked just now. `onPublish(blog)`: for the Admin.
export function WordPressDrafts({ blogs, user, title, problem, onPublish }) {
  return (
    <>
      {problem && <p className="px-5 pb-4 text-xs text-danger" role="alert">{problem} Below is how the drafts stood before.</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[740px]">
          <thead>
            <tr><th className={th}>Title</th><th className={th}>Status</th><th className={th}>With</th><th className={th}>Images</th><th className={th}>Category</th><th className={th}>Tags</th><th className={th}><span className="sr-only">What you can do</span></th></tr>
          </thead>
          <tbody>
            {blogs.map(blog => {
              const { post } = blog;
              const line = wordpressLine(blog);
              const details = post?.there ? post.details : null;
              return (
                <tr key={blog.id}>
                  <td className={td}>
                    {title(blog)}
                    {blog.doc_changed && <p className="mt-0.5 text-[11px] text-orange">Changed in Google Drive</p>}
                  </td>
                  <td className={td}>
                    <p className={`font-semibold ${line.look ? 'text-danger' : line.ready ? 'text-green-success' : ''}`}>{line.short}</p>
                    {line.look && <p className="mt-0.5 text-[11px] text-muted max-w-72">{line.text}</p>}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{withWhom(blog, user)}</td>
                  <td className={td}>{details ? imagesLine(details) : '–'}</td>
                  <td className={td}>{details ? namesLine(details.categories) : '–'}</td>
                  <td className={td}>{details ? namesLine(details.tags) : '–'}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>
                    {line.ready && user.role === 'admin'
                      ? <button type="button" className={primaryButton} aria-label={`Publish ${blog.name}`} onClick={() => onPublish(blog)}>Publish</button>
                      : post?.there && <a className={link} href={post.url} target="_blank" rel="noreferrer" aria-label={`Open ${blog.name} in WordPress`}>Open in WordPress</a>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
