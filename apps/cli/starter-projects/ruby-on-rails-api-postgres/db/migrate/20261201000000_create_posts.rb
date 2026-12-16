class CreatePosts < ActiveRecord::Migration[8.1]
  def change
    create_table :posts do |t|
      t.string :title, null: false
      t.text :content
      t.string :author_email
      t.timestamps
    end
  end
end
